import { NextRequest } from "next/server";
import { requireSmsAccess } from "@/lib/sms/api-guard";
import { apiSuccess, apiNotFound, apiValidationError, apiConflict, apiServiceUnavailable } from "@/lib/api/response";
import { optionalMaxLength } from "@/lib/api/validation";
import { filterTreeSchema } from "@/lib/filters/schema";
import { createRequestLogger } from "@/lib/logger";
import { BUSY_MESSAGE, leaseFree, readHold, releaseDraftLease, takeDraftLease } from "@/lib/sms/draft-lease";
import type { ScopedClient } from "@/lib/supabase/scoped";

interface RouteParams {
  params: Promise<{ id: string }>;
}

interface BlastRow {
  id: string;
  status: string;
}

// GET /api/v1/sms/blasts/[id]
export async function GET(_request: NextRequest, { params }: RouteParams) {
  const guard = await requireSmsAccess();
  if (!guard.ok) return guard.response;
  const { db } = guard;
  const { id } = await params;

  const { data, error } = await db.from("sms_blasts").select("*").eq("id", id).is("deleted_at", null).maybeSingle();
  if (error || !data) return apiNotFound("SMS campaign");
  return apiSuccess(data);
}

// PATCH /api/v1/sms/blasts/[id] — only while status='draft'.
export async function PATCH(request: NextRequest, { params }: RouteParams) {
  const requestId = crypto.randomUUID();
  const log = createRequestLogger({ requestId, method: "PATCH", path: "/api/v1/sms/blasts/[id]" });

  const guard = await requireSmsAccess();
  if (!guard.ok) return guard.response;
  const { db } = guard;
  const { id } = await params;

  const { data: existing, error: fetchError } = await db
    .from("sms_blasts")
    .select("id, status")
    .eq("id", id)
    .is("deleted_at", null)
    .maybeSingle();
  if (fetchError || !existing) return apiNotFound("SMS campaign");
  if ((existing as unknown as BlastRow).status !== "draft") {
    return apiConflict("Only a draft campaign can be edited");
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return apiValidationError({ body: ["Request body must be a JSON object"] });
  const b = body as Record<string, unknown>;

  const patch: Record<string, unknown> = {};

  if (b.name !== undefined) {
    const err = optionalMaxLength(200)(b.name);
    if (err) return apiValidationError({ name: [err] });
    patch.name = b.name;
  }
  if (b.body !== undefined) {
    const err = optionalMaxLength(1200)(b.body);
    if (err) return apiValidationError({ body: [err] });
    patch.body = b.body;
  }
  if (b.audience_filter !== undefined) {
    const parsed = filterTreeSchema.safeParse(b.audience_filter);
    if (!parsed.success) {
      return apiValidationError({ audience_filter: [parsed.error.issues.map((i) => i.message).join("; ") || "invalid filter tree"] });
    }
    patch.audience_filter = parsed.data;
  }
  if (Object.keys(patch).length === 0) return apiValidationError({ body: ["No editable fields provided"] });

  // Still conditional on a free draft: it may be being sent, or have been sent, since the read above.
  const { data, error } = await db.from("sms_blasts").update(patch).eq("id", id).eq("status", "draft").or(leaseFree()).select("*").maybeSingle();
  if (error) {
    log.error({ err: error }, "Failed to update sms blast");
    return apiServiceUnavailable("Failed to update SMS campaign");
  }
  if (!data) return apiConflict(BUSY_MESSAGE);

  return apiSuccess(data);
}

// DELETE /api/v1/sms/blasts/[id] — remove a blast from the campaigns list.
// Same three-way model as the email side (see email-blasts/[id]/route.ts):
//   • never-sent (no sms_messages rows)      -> HARD delete the row
//   • has send history                        -> SOFT hide (stamp deleted_at)
//   • in-flight (scheduled/queued/sending)    -> 409, must /cancel first
//   • draft holding credits (a failed send)   -> cancelled + hidden, credits returned
// sms_messages.blast_id has ON DELETE CASCADE, so a hard delete takes its
// messages with it automatically.
const IN_FLIGHT_STATUSES = new Set(["scheduled", "queued", "sending", "throttled"]);

export async function DELETE(_request: NextRequest, { params }: RouteParams) {
  const requestId = crypto.randomUUID();
  const log = createRequestLogger({ requestId, method: "DELETE", path: "/api/v1/sms/blasts/[id]" });

  const guard = await requireSmsAccess();
  if (!guard.ok) return guard.response;
  const { db } = guard;
  const { id } = await params;

  const { data: existing, error: fetchError } = await db
    .from("sms_blasts")
    .select("id, status")
    .eq("id", id)
    .is("deleted_at", null)
    .maybeSingle();
  if (fetchError || !existing) return apiNotFound("SMS campaign");
  const status = (existing as unknown as BlastRow).status;

  if (IN_FLIGHT_STATUSES.has(status)) {
    return apiConflict("This campaign is in progress — cancel it first, then delete it");
  }

  if (status !== "draft") return remove(db, id, status, null, log);

  // A draft is deleted under the same lease as a send, so the two can never cross.
  const lease = await takeDraftLease(db, id);
  if (lease.error) {
    log.error({ err: lease.error, blastId: id }, "Failed to lock the draft for delete");
    return apiServiceUnavailable("Failed to delete SMS campaign");
  }
  if (!lease.row) return apiConflict(BUSY_MESSAGE);
  try {
    const hold = await readHold(db, id);
    if (hold.held === null || hold.settled) return await remove(db, id, status, lease.stamp, log);
    return await returnHold(db, id, hold.held, lease.stamp, log);
  } catch (err) {
    log.error({ err, blastId: id }, "Failed to delete sms blast");
    return apiServiceUnavailable("Failed to delete SMS campaign");
  } finally {
    // A no-op unless the delete failed; on a hidden draft it only clears the lock.
    await releaseDraftLease(db, id, lease.stamp);
  }
}

type Log = ReturnType<typeof createRequestLogger>;

/** A draft still holding credits from a failed send. One write makes it cancelled, hidden and visible to the reaper. */
async function returnHold(db: ScopedClient, id: string, held: number, stamp: string, log: Log) {
  const now = new Date().toISOString();
  const { data, error } = await db
    .from("sms_blasts")
    .update({ status: "cancelled", deleted_at: now, completed_at: now, reserved_credits: held, started_at: null })
    .eq("id", id)
    .eq("status", "draft")
    .eq("started_at", stamp)
    .select("*")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return apiConflict(BUSY_MESSAGE);

  const { error: rowsError } = await db.from("sms_messages").update({ status: "cancelled" }).eq("blast_id", id).in("status", ["queued", "deferred"]);
  if (rowsError) log.error({ err: rowsError, blastId: id }, "Failed to cancel a deleted draft's rows");
  const { error: settleError } = await db.rpc("sms_credits_settle", { p_ref_id: id, p_reserved: held, p_actual: 0, p_ref_type: "sms_blast" });
  // sms-credit-reaper returns it: cancelled, credits reserved, no settle row.
  if (settleError) log.error({ err: settleError, blastId: id }, "sms_credits_settle failed on delete");

  return apiSuccess(data);
}

/** Hard delete when nothing was ever saved for it, otherwise hide. */
async function remove(db: ScopedClient, id: string, status: string, stamp: string | null, log: Log) {
  const { count: messageCount, error: countError } = await db
    .from("sms_messages")
    .select("id", { count: "exact", head: true })
    .eq("blast_id", id);
  if (countError) {
    log.error({ err: countError }, "Failed to check sms blast messages before delete");
    return apiServiceUnavailable("Failed to delete SMS campaign");
  }

  // Both deletes are conditional on the status read above (and, for a draft, on our lease): a schedule or send that
  // landed meanwhile must not be hidden.
  const moved = "This campaign has just changed — reload and try again";
  if ((messageCount ?? 0) === 0) {
    let removal = db.from("sms_blasts").delete().eq("id", id).eq("status", status);
    if (stamp) removal = removal.eq("started_at", stamp);
    const { data: gone, error: deleteError } = await removal.select("id").maybeSingle();
    if (!deleteError && !gone) return apiConflict(moved);
    if (deleteError) {
      log.error({ err: deleteError }, "Failed to hard-delete sms blast");
      return apiServiceUnavailable("Failed to delete SMS campaign");
    }
    return apiSuccess({ id, deleted: true });
  }

  let hide = db.from("sms_blasts").update({ deleted_at: new Date().toISOString() }).eq("id", id).eq("status", status);
  if (stamp) hide = hide.eq("started_at", stamp);
  const { data, error } = await hide.select("*").maybeSingle();
  if (!error && !data) return apiConflict(moved);
  if (error) {
    log.error({ err: error }, "Failed to soft-delete sms blast");
    return apiServiceUnavailable("Failed to delete SMS campaign");
  }

  return apiSuccess(data);
}
