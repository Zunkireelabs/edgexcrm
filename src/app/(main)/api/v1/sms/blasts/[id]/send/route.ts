import { NextRequest } from "next/server";
import { requireSmsAccess } from "@/lib/sms/api-guard";
import { apiSuccess, apiNotFound, apiConflict, apiError, apiValidationError, apiServiceUnavailable } from "@/lib/api/response";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { resolveAudience, type AudienceRow } from "@/lib/sms/audience";
import { loadTenantSmsSettings, resolveTenantTimezone } from "@/lib/sms/settings";
import { parseScheduleTime } from "@/lib/outbound/schedule-time";
import { composeRecipientMessage } from "@/lib/sms/compose";
import { ensureOptOutTokens } from "@/lib/sms/optout";
import { materializeInChunks } from "@/lib/outbound/materialize-chunks";
import { BUSY_MESSAGE, DRAFT_LEASE_MS, readHold, releaseDraftLease, takeDraftLease } from "@/lib/sms/draft-lease";
import { inngest } from "@/lib/inngest/client";
import { EMPTY_TREE, type FilterTree } from "@/lib/filters/types";
import { createRequestLogger } from "@/lib/logger";

interface RouteParams {
  params: Promise<{ id: string }>;
}

interface BlastRow {
  id: string;
  body: string;
  audience_filter: FilterTree | null;
  status: string;
}

// SMS rows are small (a phone number + a short rendered message), so this
// never hit the payload-size problem email's MATERIALIZE_CHUNK_SIZE=100 was
// built for — but a live 828-recipient blast still failed at "Failed to
// materialize recipient rows" (2026-09-06), and the plain single-insert()
// this route used gave zero visibility into why and zero ability to retry
// or resume. Chunking + retry here is the same resilience email's send
// route has (materializeInChunks, src/lib/outbound/materialize-chunks.ts):
// a transient failure on one chunk no longer kills the entire send.
const MATERIALIZE_CHUNK_SIZE = 200;

// POST /api/v1/sms/blasts/[id]/send { send_at_local? } — with a time (company wall clock) the campaign is scheduled:
// same rows, same credit hold, no event (src/lib/sms/scheduled-runner.ts sends it when due). SMS-PHASE3A-BRIEF.md §6. Order is
// fixed and load-bearing: take the draft lease -> re-resolve -> enforce cap -> clear an earlier attempt's rows ->
// materialize rows -> hold credits -> move out of draft -> emit event. Do not reorder.
//
// The cap check moved BEFORE materialize (BLAST-F1-F2-FIX-BRIEF.md §F1,
// BLAST-FINDINGS-2026-09-06.md) because the old materialize-then-cap order
// had a retry-after-shrink bypass: an over-cap call composed + materialized
// the FULL audience as 'queued' rows, then 422'd without rolling them back;
// a shrunk retry saw those rows as already-materialized (so nothing new to
// compose), the cap check passed against the shrunk audience, but the
// credit-reservation total and the dispatcher (which selects by
// blast_id + status, not by the audience that triggered this call) still
// covered every row from the original over-cap attempt. Checking the cap
// against `audience.sendable.length` before any row exists closes that.
export async function POST(request: NextRequest, { params }: RouteParams) {
  const requestId = crypto.randomUUID();
  const log = createRequestLogger({ requestId, method: "POST", path: "/api/v1/sms/blasts/[id]/send" });

  const guard = await requireSmsAccess();
  if (!guard.ok) return guard.response;
  const { auth, db } = guard;
  const { id } = await params;

  const { data: blast, error: fetchError } = await db
    .from("sms_blasts")
    .select("id, body, audience_filter, status")
    .eq("id", id)
    .is("deleted_at", null)
    .maybeSingle();
  if (fetchError || !blast) return apiNotFound("SMS campaign");
  const blastRow = blast as unknown as BlastRow;

  if (blastRow.status !== "draft") {
    return apiConflict(`Campaign is "${blastRow.status}" — only a draft campaign can be sent`);
  }

  // The time is checked before any row is written or credit held. A body that cannot be read must never mean "send now".
  const raw = await request.text();
  let input: { send_at_local?: unknown } | null = null;
  if (raw.trim()) {
    try {
      input = JSON.parse(raw);
    } catch {
      return apiValidationError({ body: ["Request body must be a JSON object"] });
    }
  }
  let sendAt: Date | null = null;
  if (input?.send_at_local !== undefined) {
    const timeZone = await resolveTenantTimezone(db, auth.tenantId, (await loadTenantSmsSettings(db)).timezone);
    const parsed = parseScheduleTime(input.send_at_local, timeZone);
    if (!parsed.ok) return parsed.response;
    sendAt = parsed.sendAt;
  }

  const lease = await takeDraftLease(db, id);
  if (lease.error) {
    log.error({ err: lease.error, blastId: id }, "Failed to lock the draft for sending");
    return apiServiceUnavailable("Failed to start the campaign. Try again.");
  }
  if (!lease.row) return apiConflict(BUSY_MESSAGE);

  let moved = false;
  try {
    return await prepareAndMove(lease.row);
  } finally {
    if (!moved) {
      const { error } = await releaseDraftLease(db, id, lease.stamp);
      if (error) log.error({ err: error, blastId: id }, "Failed to release the draft lock; it expires by itself");
    }
  }

  // Everything below runs with the lease held. The text and audience are the ones read when it was taken.
  async function prepareAndMove(draft: { body: string; audience_filter: unknown }) {
    // 3B creates drafts via POST /blasts with a " " placeholder body (the
    // create route requires a non-empty body, and the draft exists before any
    // text does) — autosave overwrites it on the first keystroke, but an
    // abandoned draft keeps the space. Sending it wastes one credit per
    // recipient on a blank SMS. The create route's placeholder stays as-is;
    // only sending an empty-after-trim body is rejected.
    if (draft.body.trim().length === 0) {
      return apiValidationError({ body: ["Campaign body is empty — add message text before sending"] });
    }

    // A draft that already holds credits (an earlier attempt failed) keeps that one hold: it is never reserved twice.
    let hold: { held: number | null; settled: boolean };
    try {
      hold = await readHold(db, id);
    } catch (holdError) {
      log.error({ err: holdError, blastId: id }, "Failed to read the credit ledger");
      return apiServiceUnavailable("Failed to check SMS credits. Try again.");
    }
    if (hold.settled) return apiConflict("This campaign's credits are already closed. Make a new campaign.");

    // Rows from an earlier attempt are replaced, unless any of them shows that something was sent or tried.
    const { count: tried, error: triedError } = await db
      .from("sms_messages")
      .select("id", { count: "exact", head: true })
      .eq("blast_id", id)
      .in("status", ["sending", "submitted", "delivered", "failed", "cancelled"]);
    if (triedError) {
      log.error({ err: triedError, blastId: id }, "Failed to check for already-sent messages");
      return apiServiceUnavailable("Failed to check existing recipient rows");
    }
    if (tried) return apiConflict("Part of this campaign already went out. Make a new campaign.");

    // 1. Re-resolve the audience server-side. Never trust a client-supplied count.
    const userClient = await createClient();
    const service = await createServiceClient();
    const audienceResult = await resolveAudience(auth, (draft.audience_filter as FilterTree | null) ?? EMPTY_TREE, { user: userClient, service, db });
    if (!audienceResult.ok) {
      return apiError("VALIDATION_ERROR", "Audience filter is no longer valid", 422, audienceResult.errors);
    }
    const { audience } = audienceResult;

    if (audience.sendable.length === 0 && audience.suppressed.length === 0) {
      return apiError("EMPTY_AUDIENCE", "No sendable recipients matched this campaign's audience filter", 422);
    }

    const settings = await loadTenantSmsSettings(db);

    // 2. Enforce max_recipients_per_blast BEFORE any compose/materialize —
    // reject with the count, never truncate. See the §F1 note above the
    // function for why this must run before rows are written.
    if (audience.sendable.length > settings.max_recipients_per_blast) {
      return apiError("MAX_RECIPIENTS_EXCEEDED", `Audience (${audience.sendable.length}) exceeds the ${settings.max_recipients_per_blast}-recipient cap for this tenant`, 422, {
        count: audience.sendable.length,
        max: settings.max_recipients_per_blast,
      });
    }

    // 3. Materialize ALL intended sms_messages rows up front — queued for
    // sendable, suppressed for the DNC-list rows (an auditable record of who
    // was NOT texted, not a silent skip).
    // Bulk-mint/read opt-out tokens for the full new-recipient set up front —
    // BLAST-F1-F2-FIX-BRIEF.md §F2. Replaces a per-recipient insert+select
    // round trip (getOrCreateOptOutToken via composeRecipientMessage): 16,000
    // recipients used to mean 32,000 sequential PostgREST calls, which timed
    // out the local connection pool (PGRST003) and, on Supabase hosted,
    // starves the app-wide PostgREST pool shared by every tenant. See
    // ensureOptOutTokens (optout.ts) for the chunking mechanics.
    const newRecipients = [...audience.sendable, ...audience.suppressed];
    const tokenByPhone = await ensureOptOutTokens(
      db,
      newRecipients.map((r) => ({ phoneE164: r.phoneE164, leadId: r.leadId }))
    );

    // Now pure/synchronous — no DB work left on this per-row path, so no
    // concurrency limiter is needed here (see concurrency.ts's header for why
    // mapWithConcurrency existed on this call site before §F2).
    function composeRow(row: AudienceRow, status: "queued" | "suppressed") {
      const token = tokenByPhone.get(row.phoneE164);
      if (!token) throw new Error(`composeRow: missing opt-out token for ${row.phoneE164}`);
      const composed = composeRecipientMessage(settings, draft.body, row, token);
      return {
        blast_id: id,
        lead_id: row.leadId,
        source: "blast" as const,
        to_phone: row.phone,
        to_phone_stored: row.lead.phone != null ? String(row.lead.phone) : null,
        body: composed.text,
        encoding: composed.segments.encoding,
        segments: composed.segments.segments,
        estimated_credits: composed.segments.credits,
        status,
      };
    }

    const newRows = [
      ...audience.sendable.map((r) => composeRow(r, "queued")),
      ...audience.suppressed.map((r) => composeRow(r, "suppressed")),
    ];

    // Stop writing before the lease can expire under us: another request may hold the draft after that.
    const outOfTime = () => Date.now() - Date.parse(lease.stamp) > DRAFT_LEASE_MS - 60_000;
    if (outOfTime()) return apiServiceUnavailable("Preparing the campaign took too long. Try again.");

    // Start clean: these never went out (checked above), and may hold old text or people who no longer match.
    const { error: clearError } = await db.from("sms_messages").delete().eq("blast_id", id).in("status", ["queued", "deferred", "suppressed"]);
    if (clearError) {
      log.error({ err: clearError, blastId: id }, "Failed to clear an earlier attempt's rows");
      return apiServiceUnavailable("Failed to prepare recipient rows");
    }

    if (newRows.length > 0) {
      const insert = async (chunk: typeof newRows) => (outOfTime() ? { error: { message: "draft lock expired" } } : db.from("sms_messages").insert(chunk));
      const materializeResult = await materializeInChunks(newRows, insert, {
        chunkSize: MATERIALIZE_CHUNK_SIZE,
        onRetry: ({ chunkIndex, attempt, error }) =>
          log.warn({ blastId: id, chunkIndex, attempt, err: error }, "Retrying sms_messages chunk after a transient failure"),
      });
      if (!materializeResult.ok) {
        log.error(
          { err: materializeResult.error, blastId: id, chunkIndex: materializeResult.failedChunkIndex, chunkSize: materializeResult.failedChunkSize },
          "Failed to materialize sms_messages rows"
        );
        return apiServiceUnavailable(`Failed to materialize recipient rows (ref: ${requestId})`);
      }
    }

    // The saved rows must be exactly this list before any credit is held or anything can be sent.
    const countRows = () => db.from("sms_messages").select("id", { count: "exact", head: true }).eq("blast_id", id);
    const [all, queued] = await Promise.all([countRows(), countRows().eq("status", "queued")]);
    if (all.error || queued.error || all.count !== newRows.length || queued.count !== audience.sendable.length) {
      log.error({ err: all.error ?? queued.error, blastId: id, saved: all.count, expected: newRows.length }, "Saved rows do not match the audience");
      return apiServiceUnavailable(`Failed to materialize recipient rows (ref: ${requestId})`);
    }
    const estimatedCredits = newRows.reduce((sum, r) => sum + (r.status === "queued" ? r.estimated_credits : 0), 0);

    // 4. Hold credits. With a hold from an earlier attempt, only check that the balance covers anything above it.
    let reservedCredits = estimatedCredits;
    if (hold.held === null) {
      const { data: reserveResult, error: reserveError } = await db.rpc("sms_credits_reserve", {
        p_amount: estimatedCredits,
        p_ref_type: "sms_blast",
        p_ref_id: id,
      });
      if (reserveError) {
        log.error({ err: reserveError, blastId: id }, "sms_credits_reserve RPC failed");
        return apiServiceUnavailable("Failed to reserve SMS credits");
      }
      const reserve = reserveResult as { ok: boolean; shortfall?: number; balance?: number };
      if (!reserve.ok) {
        return apiError("INSUFFICIENT_CREDITS", "Not enough SMS credits to send this campaign", 422, {
          shortfall: reserve.shortfall ?? estimatedCredits,
          balance: reserve.balance ?? 0,
        });
      }
    } else {
      reservedCredits = hold.held; // what is really held, so the settle adds up
      if (estimatedCredits > hold.held) {
        const { data: account, error: accountError } = await db.from("sms_credit_accounts").select("balance").maybeSingle();
        if (accountError) {
          log.error({ err: accountError, blastId: id }, "Failed to read the SMS balance");
          return apiServiceUnavailable("Failed to check SMS credits. Try again.");
        }
        const balance = (account as { balance?: number } | null)?.balance ?? 0;
        if (balance < estimatedCredits - hold.held) {
          return apiError("INSUFFICIENT_CREDITS", "Not enough SMS credits to send this campaign", 422, {
            shortfall: estimatedCredits - hold.held - balance,
            balance,
          });
        }
      }
    }

    // 5. Move the campaign out of draft, only while the lease is still ours, BEFORE any event: the job claims it from
    // 'queued'. `startedAt` also marks this attempt, so a late event from an earlier one does nothing.
    const startedAt = sendAt ? null : new Date().toISOString();
    const { data: updated, error: updateError } = await db
      .from("sms_blasts")
      .update({
        status: sendAt ? "scheduled" : "queued",
        scheduled_for: sendAt ? sendAt.toISOString() : null,
        estimated_credits: estimatedCredits,
        reserved_credits: reservedCredits,
        recipients_total: audience.sendable.length + audience.suppressed.length,
        recipients_suppressed: audience.suppressed.length,
        started_at: startedAt,
      })
      .eq("id", id)
      .eq("status", "draft")
      .eq("started_at", lease.stamp)
      .is("deleted_at", null)
      .select("*")
      .maybeSingle();

    if (updateError) {
      log.error({ err: updateError, blastId: id }, "Failed to update blast status after send");
      return apiServiceUnavailable("Failed to start the campaign. Try again.");
    }
    if (!updated) return apiConflict("This campaign has already been sent or scheduled.");
    moved = true;

    if (!sendAt) {
      try {
        await inngest.send({ name: "sms/blast.send", data: { tenantId: auth.tenantId, blastId: id, stamp: startedAt } });
      } catch (err) {
        // Nothing will run it, so it goes back to draft (only if nothing has claimed or cancelled it meanwhile).
        await db.from("sms_blasts").update({ status: "draft", started_at: null }).eq("id", id).eq("status", "queued").eq("started_at", startedAt);
        throw err;
      }
    }

    log.info({ blastId: id, sendable: audience.sendable.length, suppressed: audience.suppressed.length, estimatedCredits, scheduledFor: sendAt }, "sms blast queued for send");

    return apiSuccess({ blast: updated, queued: audience.sendable.length, suppressed: audience.suppressed.length, reservedCredits });
  }
}
