import { inngest } from "@/lib/inngest/client";
import { scopedClientForTenant } from "@/lib/supabase/scoped";
import { fetchAllRows, type PageResult } from "@/lib/supabase/paginate";
import { sendQueuedBatch } from "@/lib/sms/send";
import { loadTenantSmsSettings, resolveTenantTimezone } from "@/lib/sms/settings";
import { resolveSendWindow } from "@/lib/sms/quiet-hours";
import { createNotification, getTenantAdminRecipients } from "@/lib/notifications";
import { logger } from "@/lib/logger";

// Durable send worker for an SMS blast — SMS-PHASE3A-BRIEF.md §7. The
// /api/v1/sms/blasts/[id]/send route materializes rows, reserves credits, and
// emits sms/blast.send; this function is the ONLY thing that ever calls
// sendQueuedBatch for a blast (no second send path).

const MAX_RECIPIENTS_PER_CALL = 100;

interface BlastRow {
  id: string;
  status: string;
  reserved_credits: number | null;
  started_at: string | null;
}

const sameInstant = (a: string | null, b: string) => !!a && Date.parse(a) === Date.parse(b);

/**
 * scheduled -> queued, only for the time this event was sent for. `runStamp` (the event's own timestamp) is stored in
 * started_at, so a retry of the same run carries on and any other run does not.
 */
export async function claimScheduled(tenantId: string, blastId: string, scheduledFor: string, runStamp: string): Promise<boolean> {
  const db = await scopedClientForTenant(tenantId);
  const { data: claimed, error } = await db
    .from("sms_blasts")
    .update({ status: "queued", started_at: runStamp })
    .eq("id", blastId)
    .eq("status", "scheduled")
    .eq("scheduled_for", scheduledFor)
    .is("deleted_at", null)
    .select("id")
    .maybeSingle();
  if (error) throw new Error(`claimScheduled: ${error.message}`);
  if (claimed) return true;

  const { data, error: readError } = await db.from("sms_blasts").select("status, scheduled_for, started_at").eq("id", blastId).maybeSingle();
  if (readError) throw new Error(`claimScheduled: ${readError.message}`);
  const row = data as unknown as { status: string; scheduled_for: string | null; started_at: string | null } | null;
  return !!row && (row.status === "queued" || row.status === "sending") && sameInstant(row.started_at, runStamp) && sameInstant(row.scheduled_for, scheduledFor);
}

/**
 * queued -> sending, just before the first batch, so /cancel knows a batch may be in flight and leaves the settle to
 * finalize. True also for a retry ('sending') and for a cancel that got there first ('cancelled': no batch will load,
 * and finalize settles, which is a no-op if /cancel already did).
 */
export async function claimSending(tenantId: string, blastId: string, stamp?: string): Promise<boolean> {
  const db = await scopedClientForTenant(tenantId);
  let claim = db.from("sms_blasts").update({ status: "sending" }).eq("id", blastId).eq("status", "queued");
  if (stamp) claim = claim.eq("started_at", stamp);
  const { data: claimed, error } = await claim.select("id").maybeSingle();
  if (error) throw new Error(`claimSending: ${error.message}`);
  if (claimed) return true;

  const { data, error: readError } = await db.from("sms_blasts").select("status, started_at").eq("id", blastId).maybeSingle();
  if (readError) throw new Error(`claimSending: ${readError.message}`);
  const row = data as unknown as { status: string; started_at: string | null } | null;
  // Another attempt's campaign is not ours, whatever state it is in.
  if (stamp && !sameInstant(row?.started_at ?? null, stamp)) return false;
  const status = row?.status;
  return status === "sending" || status === "cancelled";
}

interface QueuedIdRow {
  id: string;
}

interface MessageStatusRow {
  status: string;
}

export async function loadBatchIds(tenantId: string, blastId: string): Promise<string[]> {
  const db = await scopedClientForTenant(tenantId);
  // Nothing goes out for a cancelled campaign, even if its rows were not marked.
  const { data: blast, error: blastError } = await db.from("sms_blasts").select("status").eq("id", blastId).maybeSingle();
  if (blastError) throw new Error(`loadBatchIds: ${blastError.message}`);
  if ((blast as { status?: string } | null)?.status === "cancelled") return [];
  const { data, error } = await db
    .from("sms_messages")
    .select("id")
    .eq("blast_id", blastId)
    .in("status", ["queued", "deferred"])
    .order("created_at", { ascending: true })
    .limit(MAX_RECIPIENTS_PER_CALL);
  // An empty list means "no one left" and finalizes, so a failed read must never look like one.
  if (error) throw new Error(`loadBatchIds: ${error.message}`);
  return ((data ?? []) as unknown as QueuedIdRow[]).map((r) => r.id);
}

async function batchErrorCodes(tenantId: string, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const db = await scopedClientForTenant(tenantId);
  const { data } = await db.from("sms_messages").select("error_code").in("id", ids).eq("status", "failed");
  const codes = new Set(((data ?? []) as unknown as { error_code: string | null }[]).map((r) => r.error_code).filter(Boolean) as string[]);
  return Array.from(codes);
}

interface BlastStatusRow {
  status: string;
}

// Cancels any remaining queued/deferred rows, settles reserved vs. actual
// credits (p_ref_type passed EXPLICITLY — §8 L-1: relying on the default is
// how mislabeled ledger rows come back in Phase 5; idempotent on ref_id, so
// this is a safe no-op if /cancel already settled — SMS-PHASE3A-FIXES-BRIEF.md
// F-2), and stamps the blast's final status + counters.
//
// F-1: a blast the user already cancelled (via /cancel, before this run woke
// up) must NEVER be transitioned out of 'cancelled' — not to 'failed', not
// to 'partially_failed'. Rows left 'cancelled' (by /cancel, or by this
// function's own cleanup on an insufficient_balance/invalid_token stop) are
// counted SEPARATELY from 'failed': recipients_failed means "we tried and it
// failed", not "we never got to it".
export async function finalizeBlast(
  tenantId: string,
  blastId: string,
  reservedCredits: number,
  actualCredits: number,
  stopReason: "invalid_token" | "insufficient_balance" | null
): Promise<{ finalStatus: string; sent: number; failed: number; cancelled: number; suppressed: number }> {
  const db = await scopedClientForTenant(tenantId);

  // Every read and write that decides the status throws on an error, so the step retries (the settle is idempotent).
  const { data: currentBlast, error: currentError } = await db.from("sms_blasts").select("status").eq("id", blastId).maybeSingle();
  if (currentError) throw new Error(`finalizeBlast: ${currentError.message}`);
  const wasCancelled = (currentBlast as unknown as BlastStatusRow | null)?.status === "cancelled";

  // /cancel already did this cleanup for a user-cancelled blast; only needed
  // here for the insufficient_balance/invalid_token stop paths.
  if (!wasCancelled) {
    const { error } = await db.from("sms_messages").update({ status: "cancelled" }).eq("blast_id", blastId).in("status", ["queued", "deferred"]);
    if (error) throw new Error(`finalizeBlast: ${error.message}`);
  }

  const { error: settleError } = await db.rpc("sms_credits_settle", {
    p_ref_id: blastId,
    p_reserved: reservedCredits,
    p_actual: actualCredits,
    p_ref_type: "sms_blast",
  });
  if (settleError) {
    logger.error({ err: settleError, tenantId, blastId }, "[sms-blast-send] sms_credits_settle failed");
  }

  // Paginated: an unpaged select here silently caps at PostgREST's 1000-row
  // default — a real Admizz-scale blast (thousands of rows) would report
  // wrong sent/failed/cancelled/suppressed counts and could pick the wrong
  // finalStatus off a truncated view of the blast.
  const rows = await fetchAllRows<MessageStatusRow>((offset, limit) =>
    db
      .from("sms_messages")
      .select("status")
      .eq("blast_id", blastId)
      .order("id", { ascending: true })
      .range(offset, offset + limit - 1) as unknown as Promise<PageResult<MessageStatusRow>>
  );
  const sent = rows.filter((r) => r.status === "submitted" || r.status === "delivered").length;
  const failed = rows.filter((r) => r.status === "failed").length;
  const cancelled = rows.filter((r) => r.status === "cancelled").length;
  const suppressed = rows.filter((r) => r.status === "suppressed").length;

  let finalStatus: string;
  if (wasCancelled) {
    finalStatus = "cancelled";
  } else if (stopReason === "insufficient_balance") {
    // SMS-PHASE3A-BRIEF.md §7: always partially_failed on this stop, even if
    // nothing was sent yet — it's a mid-blast stop, not a clean failure.
    finalStatus = "partially_failed";
  } else if (failed === 0 && cancelled === 0) {
    finalStatus = "sent";
  } else if (sent === 0) {
    finalStatus = "failed";
  } else {
    finalStatus = "partially_failed";
  }

  const totals = {
    actual_credits: actualCredits,
    recipients_sent: sent,
    recipients_failed: failed,
    recipients_suppressed: suppressed,
    completed_at: new Date().toISOString(),
  };
  // A cancel that landed since the read above must not be overwritten.
  if (!wasCancelled) {
    const { data: written, error } = await db.from("sms_blasts").update({ status: finalStatus, ...totals }).eq("id", blastId).neq("status", "cancelled").select("id");
    if (error) throw new Error(`finalizeBlast: ${error.message}`);
    if (!((written ?? []) as unknown[]).length) finalStatus = "cancelled";
  }
  if (finalStatus === "cancelled") {
    const { error } = await db.from("sms_blasts").update({ status: "cancelled", ...totals }).eq("id", blastId);
    if (error) throw new Error(`finalizeBlast: ${error.message}`);
  }

  return { finalStatus, sent, failed, cancelled, suppressed };
}

export const smsBlastSend = inngest.createFunction(
  {
    id: "sms-blast-send",
    triggers: [{ event: "sms/blast.send" }],
    // Two blasts for one tenant must never interleave.
    concurrency: [{ key: "event.data.tenantId", limit: 1 }],
  },
  async ({ event, step }) => {
    const { tenantId, blastId, scheduledFor, stamp: sentStamp } = event.data as { tenantId: string; blastId: string; scheduledFor?: string; stamp?: string };
    // Which attempt this run belongs to; it must match the campaign's started_at. Events sent before this had none.
    const stamp = scheduledFor ? new Date(event.ts ?? 0).toISOString() : sentStamp;

    // A scheduled campaign: only the run that claims it for this exact time touches anything.
    if (scheduledFor) {
      const claimed = await step.run("claim-scheduled", () => claimScheduled(tenantId, blastId, scheduledFor, stamp!));
      if (!claimed) return { skipped: true, reason: "not claimed" };
    }

    const blast = await step.run("load-blast", async () => {
      const db = await scopedClientForTenant(tenantId);
      const { data, error } = await db.from("sms_blasts").select("id, status, reserved_credits, started_at").eq("id", blastId).maybeSingle();
      if (error) throw new Error(`load-blast: ${error.message}`);
      return (data as unknown as BlastRow | null) ?? null;
    });
    if (!blast) return { skipped: true, reason: "blast not found" };

    if (blast.status === "draft" || blast.status === "scheduled") return { skipped: true, reason: `campaign is ${blast.status}` };
    if (stamp && !sameInstant(blast.started_at, stamp)) return { skipped: true, reason: "an earlier attempt's event" };

    // Quiet hours: resolveSendWindow is pure (Phase 2) — this is where 3A
    // wires it. Not allowed right now -> defer every queued row and sleep
    // until the window opens, then release them back to queued.
    const quietHoursCheck = await step.run("check-quiet-hours", async () => {
      const db = await scopedClientForTenant(tenantId);
      const settings = await loadTenantSmsSettings(db);
      if (!settings.quiet_hours_enabled) return { allowed: true as const };
      const timezone = await resolveTenantTimezone(db, tenantId, settings.timezone);
      const window = resolveSendWindow(new Date(), timezone, settings.quiet_hours_start, settings.quiet_hours_end);
      if (window.allowed) return { allowed: true as const };
      await db
        .from("sms_messages")
        .update({ status: "deferred", deferred_until: window.deferUntil.toISOString() })
        .eq("blast_id", blastId)
        .eq("status", "queued");
      return { allowed: false as const, deferUntil: window.deferUntil.toISOString() };
    });

    if (!quietHoursCheck.allowed) {
      await step.sleepUntil("quiet-hours-release", new Date(quietHoursCheck.deferUntil));
      await step.run("release-deferred", async () => {
        const db = await scopedClientForTenant(tenantId);
        await db.from("sms_messages").update({ status: "queued" }).eq("blast_id", blastId).eq("status", "deferred");
      });
    }

    if (!(await step.run("claim-sending", () => claimSending(tenantId, blastId, stamp)))) return { skipped: true, reason: "not ours to send" };

    let totalActualCredits = 0;
    let stopReason: "invalid_token" | "insufficient_balance" | null = null;
    let batchIndex = 0;

    // Batches of MAX_RECIPIENTS_PER_CALL as memoized step.runs. Aakash's
    // per-call limits are undocumented; stay conservative.
    for (;;) {
      const ids = await step.run(`load-batch-${batchIndex}`, () => loadBatchIds(tenantId, blastId));
      if (ids.length === 0) break;

      const result = await step.run(`send-batch-${batchIndex}`, () => sendQueuedBatch(tenantId, ids));
      totalActualCredits += result.totalCreditsCharged;

      const errorCodes = await step.run(`check-batch-${batchIndex}`, () => batchErrorCodes(tenantId, ids));

      if (errorCodes.includes("invalid_token")) {
        // Retrying is pointless — the box's IP changed or the token died.
        logger.error({ tenantId, blastId, batchIndex }, "[sms-blast-send] invalid_token — aborting blast");
        stopReason = "invalid_token";
        break;
      }
      if (errorCodes.includes("insufficient_balance")) {
        stopReason = "insufficient_balance";
        break;
      }

      batchIndex++;
      if (ids.length === MAX_RECIPIENTS_PER_CALL) {
        await step.sleep(`sleep-after-batch-${batchIndex}`, "2s");
      }
    }

    const outcome = await step.run("finalize", () =>
      finalizeBlast(tenantId, blastId, blast.reserved_credits ?? totalActualCredits, totalActualCredits, stopReason)
    );

    // SMS-PHASE4-FIX-F7-BRIEF.md item 1: hand off to the event-driven
    // delivery poller (sms-delivery-poll.ts) instead of relying on its
    // */10 sweep. Only when something actually sent — a blast with nothing
    // in `submitted` has nothing to poll for.
    if (outcome.sent > 0) {
      await step.run("emit-poll-receipts-event", () => inngest.send({ name: "sms/blast.poll-receipts", data: { tenantId, blastId } }));
    }

    if (stopReason === "insufficient_balance") {
      await step.run("notify-low-credits", async () => {
        const db = await scopedClientForTenant(tenantId);
        const admins = await getTenantAdminRecipients(db.raw(), tenantId);
        await Promise.all(
          admins.map((userId) =>
            createNotification({
              tenantId,
              userId,
              type: "sms_credits_low",
              title: "SMS campaign stopped: not enough credits",
              message: "An SMS campaign stopped partway because the SMS credits ran out. The remaining people did not get it.",
              link: `/sms/${blastId}`,
            })
          )
        );
      });
    }

    return { blastId, stopReason, ...outcome };
  }
);
