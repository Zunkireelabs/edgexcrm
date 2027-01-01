import { NextRequest } from "next/server";
import { requireEmailCampaignsAccess } from "@/lib/email/outbound/api-guard";
import { apiSuccess, apiNotFound, apiConflict, apiServiceUnavailable } from "@/lib/api/response";
import { createRequestLogger } from "@/lib/logger";
import { finalizeEmailBlast } from "@/lib/email/outbound/blast-runner";

interface RouteParams {
  params: Promise<{ id: string }>;
}

interface BlastRow {
  id: string;
  status: string;
}

// A scheduled campaign is not cancelled here: DELETE .../schedule puts it back to draft.
const CANCELLABLE_STATUSES = new Set(["queued", "sending", "throttled"]);

// POST /api/v1/email-blasts/[id]/cancel — mirrors sms/blasts/[id]/cancel's
// cancel-then-let-the-worker-notice shape, minus the credit settle step (no
// per-send provider cost to reconcile for email). Cancels remaining
// queued email_messages rows for this blast; safe to race against the worker
// — finalizeEmailBlast (blast-runner.ts) must never transition a blast
// OUT of 'cancelled' once this route has set it (F-1 in the SMS precedent).
export async function POST(_request: NextRequest, { params }: RouteParams) {
  const requestId = crypto.randomUUID();
  const log = createRequestLogger({ requestId, method: "POST", path: "/api/v1/email-blasts/[id]/cancel" });

  const guard = await requireEmailCampaignsAccess();
  if (!guard.ok) return guard.response;
  const { auth, db } = guard;
  const { id } = await params;

  const { data: blast, error: fetchError } = await db.from("email_blasts").select("id, status").eq("id", id).maybeSingle();
  if (fetchError || !blast) return apiNotFound("Email campaign");
  const blastRow = blast as unknown as BlastRow;

  if (!CANCELLABLE_STATUSES.has(blastRow.status)) {
    return apiConflict(`Campaign is "${blastRow.status}" — only queued/sending/throttled campaigns can be cancelled`);
  }

  const { error: messagesError } = await db
    .from("email_messages")
    .update({ status: "cancelled" })
    .eq("source", "blast")
    .eq("source_id", id)
    .eq("status", "queued");
  if (messagesError) {
    log.error({ err: messagesError, blastId: id }, "Failed to cancel pending email_messages rows");
    return apiServiceUnavailable("Failed to cancel pending messages");
  }

  const { data: updated, error: updateError } = await db
    .from("email_blasts")
    .update({ status: "cancelled", completed_at: new Date().toISOString() })
    .eq("id", id)
    .select("*")
    .single();
  if (updateError) {
    log.error({ err: updateError, blastId: id }, "Failed to mark blast cancelled");
    return apiServiceUnavailable("Failed to cancel campaign");
  }

  // The totals, for a campaign cancelled before its list was finished. The cancel stands even if this fails.
  await finalizeEmailBlast(auth.tenantId, id).catch((err) => log.error({ err, blastId: id }, "Failed to total the cancelled campaign"));

  return apiSuccess(updated);
}
