import { NextRequest } from "next/server";
import { requireSmsAccess } from "@/lib/sms/api-guard";
import { apiSuccess, apiNotFound, apiConflict, apiServiceUnavailable } from "@/lib/api/response";
import { createRequestLogger } from "@/lib/logger";

interface RouteParams {
  params: Promise<{ id: string }>;
}

interface BlastRow {
  id: string;
  status: string;
  reserved_credits: number | null;
}

interface CreditRow {
  provider_credit: number | null;
}

const CANCELLABLE_STATUSES = new Set(["scheduled", "queued", "sending"]);

// POST /api/v1/sms/blasts/[id]/cancel — flips the campaign to 'cancelled' first, only from the status it was read in,
// so the job's claim and this can never both win. Then cancels the unsent rows. Whether it also settles depends on the
// status it was flipped FROM (SMS-PHASE3A-FIX-F5-BRIEF.md):
//
//   scheduled/queued -> settle now. No batch can be running or start (the job sets 'sending' before its first batch).
//   If the settle fails, sms-credit-reaper picks it up: a cancelled campaign with no settle ledger row.
//
//   sending -> do NOT settle here. A send-batch-N step may be running RIGHT NOW and submit more messages after our
//   snapshot; sms_credits_settle is idempotent on ref_id, so settling early would make finalizeBlast's later, complete
//   settle a no-op and undercharge the ledger (F-5).
//
// Do not collapse this back into one unconditional settle call.
export async function POST(_request: NextRequest, { params }: RouteParams) {
  const requestId = crypto.randomUUID();
  const log = createRequestLogger({ requestId, method: "POST", path: "/api/v1/sms/blasts/[id]/cancel" });

  const guard = await requireSmsAccess();
  if (!guard.ok) return guard.response;
  const { db } = guard;
  const { id } = await params;

  let was: string | null = null;
  let blastRow: BlastRow | null = null;
  // The status only moves forward (scheduled -> queued -> sending), so three reads cover every race with the job.
  for (let attempt = 0; attempt < 3 && !blastRow; attempt++) {
    const { data: blast, error: fetchError } = await db.from("sms_blasts").select("id, status, reserved_credits").eq("id", id).maybeSingle();
    if (fetchError || !blast) return apiNotFound("SMS campaign");
    was = (blast as unknown as BlastRow).status;
    if (!CANCELLABLE_STATUSES.has(was)) {
      return apiConflict(`Campaign is "${was}" — only scheduled/queued/sending campaigns can be cancelled`);
    }

    const { data: flipped, error: flipError } = await db
      .from("sms_blasts")
      .update({ status: "cancelled" })
      .eq("id", id)
      .eq("status", was)
      .select("*")
      .maybeSingle();
    if (flipError) {
      log.error({ err: flipError, blastId: id }, "Failed to mark blast cancelled");
      return apiServiceUnavailable("Failed to cancel campaign");
    }
    blastRow = flipped as unknown as BlastRow | null;
  }
  if (!blastRow) return apiConflict("This campaign is changing right now. Try again.");

  const { error: messagesError } = await db
    .from("sms_messages")
    .update({ status: "cancelled" })
    .eq("blast_id", id)
    .in("status", ["queued", "deferred"]);
  if (messagesError) {
    // The job sends nothing for a cancelled campaign, so these rows cannot go out.
    log.error({ err: messagesError, blastId: id }, "Failed to cancel pending sms_messages rows");
  }

  // 'sending': leave settling to finalizeBlast, which reaches it within seconds, with the true total charged.
  if (was === "sending") return apiSuccess(blastRow);

  // actual = what the provider has ALREADY charged for this blast, not 0 — settling at 0 after some messages went out
  // would refund credits we really spent.
  const { data: chargedRows, error: chargedError } = await db
    .from("sms_messages")
    .select("provider_credit")
    .eq("blast_id", id)
    .in("status", ["submitted", "delivered"]);
  if (chargedError) {
    log.error({ err: chargedError, blastId: id }, "Failed to total already-charged sms credits");
    return apiServiceUnavailable("The campaign is cancelled. Its held credits will be returned within a day.");
  }
  const actualCredits = ((chargedRows ?? []) as unknown as CreditRow[]).reduce((sum, r) => sum + (r.provider_credit ?? 0), 0);

  const { error: settleError } = await db.rpc("sms_credits_settle", {
    p_ref_id: id,
    p_reserved: blastRow.reserved_credits ?? 0,
    p_actual: actualCredits,
    p_ref_type: "sms_blast",
  });
  if (settleError) {
    log.error({ err: settleError, blastId: id }, "sms_credits_settle failed on cancel");
    return apiServiceUnavailable("The campaign is cancelled. Its held credits will be returned within a day.");
  }

  const { data: updated, error: updateError } = await db
    .from("sms_blasts")
    .update({ actual_credits: actualCredits, completed_at: new Date().toISOString() })
    .eq("id", id)
    .select("*")
    .single();
  if (updateError) {
    log.error({ err: updateError, blastId: id }, "Failed to stamp the cancelled blast");
    return apiSuccess({ ...blastRow, actual_credits: actualCredits });
  }

  return apiSuccess(updated);
}
