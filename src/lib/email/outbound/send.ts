import { scopedClientForTenant } from "@/lib/supabase/scoped";
import { resolveTenantSender } from "../sender";
import { getResendClient } from "../index";
import { applyEmailEnvGuard } from "./env-guard";
import { loadSuppressedEmails, normalizeEmail } from "./suppression";
import { getOrCreateUnsubscribeToken, unsubscribeUrl, injectUnsubscribe } from "./unsubscribe";
import { buildBulkEmailHeaders } from "./headers";
import { getDailyCapStatus } from "./cap";
import { acquireResendRateLimitSlot } from "./rate-limit";
import { getEmailTransportMode, sendStubEmail } from "./transport";
import {
  provisionBulkReplyCapture,
  finalizeBulkReplyCapture,
  parseFromHeader,
  type SentReplyRecord,
} from "./reply-capture";
import { mapWithConcurrency } from "@/lib/sms/concurrency";
import { logger } from "@/lib/logger";

// The single orchestration path every future caller (Phase 1 blasts, Phase 2
// sequence auto-send, Phase 3 channel routing) goes through, and only this
// function. Modeled on sendQueuedBatch in src/lib/sms/send.ts — same shape,
// same ordering of safety checks, for the other channel.

const RECLAIM_THRESHOLD_MS = 15 * 60 * 1000; // §5.2
const MAX_RECLAIM_ATTEMPTS = 3;
const SEND_CONCURRENCY = 5;
const SENT_WRITE_ATTEMPTS = 3;
// A rate_limit_exceeded response is transient by definition (Resend saying
// "not now", not "this address is bad") — retry it a few times with backoff
// before giving up, instead of marking a perfectly good recipient permanently
// 'failed' on the first 429. acquireResendRateLimitSlot() above should make
// this rare in practice; this is the safety net for whatever still slips
// through (e.g. another concurrent Resend caller in this same process).
const MAX_RATE_LIMIT_RETRIES = 3;
const RATE_LIMIT_RETRY_BASE_MS = 300;

interface QueuedEmailRow {
  id: string;
  tenant_id: string;
  lead_id: string | null;
  to_email: string;
  subject: string;
  body_html: string;
  status: string;
  sending_started_at: string | null;
  attempt_count: number;
}

export interface SendQueuedEmailBatchResult {
  /** Campaign rows left queued for the next pass. */
  deferred?: number;
  sent: number;
  failed: number;
  suppressed: number;
  throttled: number;
}

export interface SendQueuedEmailBatchOptions {
  /**
   * OUTREACH-PHASE2-BRIEF.md §5.3 — pass "blast" from blast-runner.ts so
   * the shared daily cap reserves headroom for due drip sends first; the
   * drip worker (sequence-autosend-runner.ts) omits this and always sees the full
   * remaining. See cap.ts's GetDailyCapStatusOptions doc for the mechanism.
   */
  capCaller?: "blast" | "drip";
  /** A campaign's typed From name. Used only with capCaller "blast". */
  fromName?: string | null;
}

export async function sendQueuedEmailBatch(
  tenantId: string,
  messageIds: string[],
  opts: SendQueuedEmailBatchOptions = {}
): Promise<SendQueuedEmailBatchResult> {
  if (messageIds.length === 0) return { sent: 0, failed: 0, suppressed: 0, throttled: 0 };

  const db = await scopedClientForTenant(tenantId);

  // Step 1: load rows in ('queued','sending'). 'sending' is included for the
  // reclaim path below — a row stranded there after a crash is invisible to a
  // queued-only query and would otherwise never be retried or reported.
  const { data: rows, error } = await db
    .from("email_messages")
    .select("id, tenant_id, lead_id, to_email, subject, body_html, status, sending_started_at, attempt_count")
    .in("id", messageIds)
    .in("status", ["queued", "sending"]);

  if (error) throw new Error(`sendQueuedEmailBatch: failed to load messages: ${error.message}`);
  const loaded = (rows ?? []) as unknown as QueuedEmailRow[];
  if (loaded.length === 0) return { sent: 0, failed: 0, suppressed: 0, throttled: 0 };

  // §5.2 — a 'sending' row whose sending_started_at is older than 15 minutes
  // is reclaimable, up to attempt_count < 3, after which it goes to 'failed'
  // with an explicit error code rather than retrying forever. A 'sending' row
  // that is NOT yet stale is left untouched — it may genuinely be in flight.
  const now = Date.now();
  const sendable: QueuedEmailRow[] = [];
  const strandedFailIds: string[] = [];

  for (const row of loaded) {
    if (row.status === "queued") {
      sendable.push(row);
      continue;
    }
    const startedAtMs = row.sending_started_at ? new Date(row.sending_started_at).getTime() : 0;
    if (now - startedAtMs < RECLAIM_THRESHOLD_MS) continue; // not stale — may be genuinely in flight
    if (row.attempt_count >= MAX_RECLAIM_ATTEMPTS) {
      strandedFailIds.push(row.id);
      continue;
    }
    sendable.push(row);
  }

  if (strandedFailIds.length > 0) {
    logger.warn(
      { tenantId, strandedIds: strandedFailIds },
      "sendQueuedEmailBatch: stranded 'sending' row(s) exceeded max reclaim attempts — marking failed"
    );
    await db
      .from("email_messages")
      .update({
        status: "failed",
        error_code: "stranded_max_attempts",
        error_message: "Exceeded max reclaim attempts after being stranded in 'sending'.",
      })
      .in("id", strandedFailIds);
  }

  if (sendable.length === 0) {
    return { sent: 0, failed: strandedFailIds.length, suppressed: 0, throttled: 0 };
  }

  // Step 2: suppression safety net (§4.6 / §6.4). Redundant with Phase 1's
  // audience materialization on purpose — this is the one line of code every
  // send in the system passes through. One batched query, never one per
  // recipient (loadSuppressedEmails' contract). Should almost never fire.
  const emailByMessageId = new Map(sendable.map((m) => [m.id, normalizeEmail(m.to_email)]));
  const suppressedSet = await loadSuppressedEmails(db, tenantId, [...new Set(emailByMessageId.values())]);

  const toSend: QueuedEmailRow[] = [];
  const suppressedRows: QueuedEmailRow[] = [];
  for (const msg of sendable) {
    if (suppressedSet.has(emailByMessageId.get(msg.id)!)) suppressedRows.push(msg);
    else toSend.push(msg);
  }

  if (suppressedRows.length > 0) {
    logger.warn(
      { tenantId, suppressedCount: suppressedRows.length, suppressedIds: suppressedRows.map((m) => m.id) },
      "sendQueuedEmailBatch: recipient(s) found on the suppression list at send time — dropped. This safety net should " +
        "rarely fire; if it does often, the audience-materialization filter (Phase 1) is not doing its job."
    );
    await db
      .from("email_messages")
      .update({ status: "suppressed" })
      .in(
        "id",
        suppressedRows.map((m) => m.id)
      );
  }

  const failedSoFar = strandedFailIds.length;

  if (toSend.length === 0) {
    return { sent: 0, failed: failedSoFar, suppressed: suppressedRows.length, throttled: 0 };
  }

  // Step 3: daily cap. Over cap -> leave the remainder 'queued' and report a
  // throttled count. Never drop, never silently succeed. Shared with the
  // blast /preview route (Phase 1) via getDailyCapStatus — one place computes
  // "remaining today," so preview and enforcement can never drift apart.
  const { dailyCap, sentToday, remaining: remainingCapacity } = await getDailyCapStatus(db, {
    reserveForDrip: opts.capCaller === "blast",
  });

  const withinCap = toSend.slice(0, remainingCapacity);
  const throttledRows = toSend.slice(remainingCapacity);

  if (throttledRows.length > 0) {
    logger.warn(
      { tenantId, throttledCount: throttledRows.length, dailyCap, sentToday },
      "sendQueuedEmailBatch: daily send cap reached — remainder left queued, not dropped."
    );
  }

  if (withinCap.length === 0) {
    return { sent: 0, failed: failedSoFar, suppressed: suppressedRows.length, throttled: throttledRows.length };
  }

  // Step 4: sender resolution — already live, do not reimplement.
  // A campaign waits when the settings cannot be read (nothing has been touched yet, so its rows stay queued);
  // every other email keeps the fallback sender.
  const isCampaign = opts.capCaller === "blast";
  const sender = isCampaign
    ? await resolveTenantSender(tenantId, { nameOverride: opts.fromName || undefined, throwOnReadError: true })
    : await resolveTenantSender(tenantId);
  // The From name may be a person; the footer and reply address still name the company.
  const orgName = isCampaign ? sender.companyName : sender.orgName;

  // Reply capture (see reply-capture.ts): when inbound is enabled, point each message's
  // Reply-To at a per-message EdgeX address so the lead's reply lands on the lead and can
  // stop the sequence. Returns an EMPTY map — and runs no queries — when inbound is off, so
  // the send below is unchanged. Never throws; any failure falls back to sender.replyTo.
  const replyCapture = await provisionBulkReplyCapture(
    db,
    withinCap.map((m) => ({ id: m.id, lead_id: m.lead_id, subject: m.subject })),
    orgName
  );
  const sentReplyRecords = new Map<string, SentReplyRecord>();
  const senderParts = parseFromHeader(sender.from);
  const noteSent = (msg: QueuedEmailRow, providerMessageId: string | null) => {
    const provisioned = replyCapture.get(msg.id);
    if (!provisioned) return;
    sentReplyRecords.set(msg.id, {
      provisioned,
      bodyHtml: msg.body_html,
      toEmail: msg.to_email,
      fromAddress: senderParts.address,
      fromName: senderParts.name,
      providerMessageId,
    });
  };

  // F3 (docs/BLAST-FINDINGS-2026-09-06.md) — fail-closed transport seam.
  // Defaults to "stub" everywhere except real production; RESEND_API_KEY is
  // only required, and only ever touched, when transportMode === "resend".
  const transportMode = getEmailTransportMode();
  let resend: ReturnType<typeof getResendClient> = null;
  if (transportMode === "resend") {
    resend = getResendClient();
    if (!resend) {
      throw new Error("sendQueuedEmailBatch: RESEND_API_KEY not configured.");
    }
  }

  let sent = 0;
  let deferred = 0;
  // A row that throws stops new rows from starting, and is re-thrown only once every worker has stopped.
  let abort: { error: unknown } | null = null;

  // The provider already has the email, so this write is retried and its failure never turns the row into 'failed'.
  // A row left 'sending' is reclaimed later, and the idempotency key stops a second delivery.
  const markSent = async (id: string, providerMessageId: string | null) => {
    let lastError: unknown;
    for (let attempt = 0; attempt < SENT_WRITE_ATTEMPTS; attempt++) {
      if (attempt) await new Promise((resolve) => setTimeout(resolve, RATE_LIMIT_RETRY_BASE_MS * attempt));
      try {
        const { error: writeError } = await db
          .from("email_messages")
          .update({ status: "sent", provider_message_id: providerMessageId, sent_at: new Date().toISOString() })
          .eq("id", id);
        if (!writeError) return;
        lastError = writeError;
      } catch (err) {
        lastError = err;
      }
    }
    logger.error({ tenantId, messageId: id, providerMessageId, err: lastError }, "sendQueuedEmailBatch: sent, but could not record it");
  };

  // TEMPORARY REVERT (2026-09-24) — the bulk-mint path (ensureUnsubscribeTokens,
  // called once per batch up front) was shipped in PR #567 to fix real
  // connection-pool contention, but every blast on staging afterward got
  // stuck permanently at status:'sending' with recipients stuck 'queued' —
  // the worker reaches this function and never completes a single send, with
  // no error surfaced anywhere in our own logs (a background-job failure here
  // only shows up in Inngest's dashboard, which this revert was made without
  // access to). Reverting to the proven-working per-row
  // getOrCreateUnsubscribeToken call to restore sending while the bulk-mint
  // path is root-caused separately. See unsubscribe.ts — ensureUnsubscribeTokens
  // is left in place (and its tests), just unused by this call site, so the
  // real fix can re-wire it here once the actual failure is understood.
  //
  // Step 5/6: per row, get-or-create the unsubscribe token, inject the
  // footer, build headers, apply the env guard, flip to 'sending', call
  // Resend, write back. Bounded concurrency (5 in flight) so a 16k batch
  // doesn't open 16k sockets at once — reused from src/lib/sms/concurrency.ts
  // rather than a second implementation.
  //
  // §5.3: one row = one resend.emails.send() call, always exactly one
  // recipient in `to`. Never cc/bcc, never Resend's batch endpoint. This
  // makes the NEW-1 attribution-by-array-index bug structurally unreachable —
  // each call's response id belongs unambiguously to the row that made it.
  const sendOne = async (msg: QueuedEmailRow) => {
    // Env guard runs BEFORE any row mutation and is never caught here — a
    // misconfigured sandbox (EMAIL_TEST_RECIPIENTS empty) must abort the
    // whole batch, not be silently swallowed into a per-row 'failed'.
    const guarded = applyEmailEnvGuard(normalizeEmail(msg.to_email), msg.subject);

    let token: string;
    try {
      token = await getOrCreateUnsubscribeToken(db, tenantId, msg.to_email, msg.lead_id);
    } catch (err) {
      // Campaigns: the row stays 'queued' for the next pass and the other rows carry on.
      if (!isCampaign) throw err;
      deferred += 1;
      logger.error({ tenantId, messageId: msg.id, err }, "sendQueuedEmailBatch: no unsubscribe link, left queued");
      return;
    }
    const unsubUrl = unsubscribeUrl(token);
    const bodyWithFooter = injectUnsubscribe(msg.body_html, unsubUrl, {
      orgName,
      mailingAddress: sender.mailingAddress,
    });
    const headers = buildBulkEmailHeaders(unsubUrl);

    await db
      .from("email_messages")
      .update({
        status: "sending",
        sending_started_at: new Date().toISOString(),
        attempt_count: msg.attempt_count + 1,
      })
      .eq("id", msg.id);

    try {
      // Stub transport: record the call and mark 'sent' immediately, no
      // network call, no rate-limit pacing (nothing to pace against a
      // provider that was never called). This is what makes it safe to run
      // blast-scale Section 4 at 16,000 recipients for the first time.
      if (transportMode === "stub") {
        const { data } = sendStubEmail({ to: guarded.to, from: sender.from, subject: guarded.subject, html: bodyWithFooter });
        sent += 1;
        noteSent(msg, data.id);
        await markSent(msg.id, data.id);
        return;
      }

      // Per-message EdgeX reply address when capture is on, else the tenant's configured Reply-To.
      const replyTo = replyCapture.get(msg.id)?.replyTo ?? sender.replyTo;
      let rateLimitRetries = 0;
      for (;;) {
        await acquireResendRateLimitSlot();
        const { data, error: sendError } = await resend!.emails.send(
          {
            from: sender.from,
            ...(replyTo ? { replyTo } : {}),
            to: guarded.to,
            subject: guarded.subject,
            html: bodyWithFooter,
            headers,
          },
          // Campaigns only: a retried row is delivered once.
          ...(isCampaign ? [{ idempotencyKey: msg.id }] : [])
        );

        // The key was already accepted with other content (a new reply address on a retry): the email went out.
        if (isCampaign && sendError?.name === "invalid_idempotent_request") {
          sent += 1;
          await markSent(msg.id, null);
          return;
        }
        // The first request with this key is still running: leave the row 'sending' for a later pass.
        if (isCampaign && sendError?.name === "concurrent_idempotent_requests") return;

        if (sendError) {
          // A 429 is Resend saying "not now", not "this address is bad" — a
          // handful of retries with backoff recovers it instead of
          // permanently failing a perfectly good recipient (the actual bug:
          // every rate-limited row used to be marked 'failed' on the first
          // hit, see this function's module comment).
          if (sendError.name === "rate_limit_exceeded" && rateLimitRetries < MAX_RATE_LIMIT_RETRIES) {
            rateLimitRetries += 1;
            await new Promise((resolve) => setTimeout(resolve, RATE_LIMIT_RETRY_BASE_MS * rateLimitRetries));
            continue;
          }
          await db
            .from("email_messages")
            .update({ status: "failed", error_code: "provider_error", error_message: sendError.message })
            .eq("id", msg.id);
          return;
        }

        sent += 1;
        noteSent(msg, data?.id ?? null);
        await markSent(msg.id, data?.id ?? null);
        return;
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : "Unknown error";
      await db
        .from("email_messages")
        .update({ status: "failed", error_code: "exception", error_message: message })
        .eq("id", msg.id);
    }
  };

  await mapWithConcurrency(withinCap, SEND_CONCURRENCY, async (msg) => {
    if (abort) return;
    try {
      await sendOne(msg);
    } catch (error) {
      abort ??= { error };
    }
  }).finally(() =>
    // Messages that went out: record them on their thread. Messages that did not (including when
    // the env guard aborts the whole batch above): remove the provisional thread + token so nothing
    // is left behind as an empty thread. Never throws; returns at once when reply capture is off.
    finalizeBulkReplyCapture(db, replyCapture, sentReplyRecords)
  );

  const aborted = abort as { error: unknown } | null;
  if (aborted) throw aborted.error;

  const failed = failedSoFar + (withinCap.length - sent - deferred);

  return { sent, failed, suppressed: suppressedRows.length, throttled: throttledRows.length, ...(deferred ? { deferred } : {}) };
}
