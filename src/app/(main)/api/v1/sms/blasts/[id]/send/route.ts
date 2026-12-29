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
import { fetchAllRows, type PageResult } from "@/lib/supabase/paginate";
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

// Mirrors resolveAudienceCore's own comment (src/lib/outbound/audience.ts):
// PostgREST silently caps an unpaged select at 1000 rows. This query is only
// checking "which leads are already materialized for this blast" — read on
// a RETRY of a large (real Admizz-scale) blast, so leaving it unpaged would
// silently treat rows past the first 1000 as new, re-inserting them and
// hitting the (blast_id, lead_id) unique index — the exact failure this
// route exists to avoid on a retry.
const EXISTING_ROWS_PAGE_SIZE = 1000;

// POST /api/v1/sms/blasts/[id]/send { send_at_local? } — with a time (company wall clock) the campaign is scheduled:
// same rows, same credit hold, no event (src/lib/sms/scheduled-runner.ts sends it when due). SMS-PHASE3A-BRIEF.md §6. Order is
// fixed and load-bearing: re-resolve -> enforce cap -> materialize rows ->
// reserve -> emit event. Do not reorder.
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

  // 3B creates drafts via POST /blasts with a " " placeholder body (the
  // create route requires a non-empty body, and the draft exists before any
  // text does) — autosave overwrites it on the first keystroke, but an
  // abandoned draft keeps the space. Sending it wastes one credit per
  // recipient on a blank SMS. The create route's placeholder stays as-is;
  // only sending an empty-after-trim body is rejected.
  if (blastRow.body.trim().length === 0) {
    return apiValidationError({ body: ["Campaign body is empty — add message text before sending"] });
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

  // 1. Re-resolve the audience server-side. Never trust a client-supplied count.
  const userClient = await createClient();
  const service = await createServiceClient();
  const audienceResult = await resolveAudience(auth, blastRow.audience_filter ?? EMPTY_TREE, { user: userClient, service, db });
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
  // was NOT texted, not a silent skip). Idempotency backbone per migration
  // 203: a retried call must never double-materialize a lead.
  //
  // uq_sms_message_blast_lead is a PARTIAL unique index (WHERE blast_id IS
  // NOT NULL) — PostgREST's upsert(onConflict) issues a bare
  // `ON CONFLICT (blast_id, lead_id) DO NOTHING` with no WHERE clause, which
  // Postgres refuses to match against a partial index (42P10: no unique or
  // exclusion constraint matching the ON CONFLICT specification — there is
  // no way to pass a matching predicate through PostgREST's upsert). Skip
  // already-materialized (blast_id, lead_id) pairs at the application layer
  // instead and plain-insert() only what's new.
  // fetchAllRows (not a hand-rolled loop — paginate.ts's own comment says
  // use the helper) with an explicit deterministic order: offset paging over
  // an unordered result can skip a row at a page boundary, and a skipped row
  // here means that lead is treated as new, re-inserted, and fails the
  // (blast_id, lead_id) unique index — the exact retry failure this route
  // exists to avoid.
  let existingRows: { lead_id: string | null }[];
  try {
    existingRows = await fetchAllRows<{ lead_id: string | null }>(
      (offset, limit) =>
        db
          .from("sms_messages")
          .select("lead_id")
          .eq("blast_id", id)
          .order("id", { ascending: true })
          .range(offset, offset + limit - 1) as unknown as Promise<PageResult<{ lead_id: string | null }>>,
      EXISTING_ROWS_PAGE_SIZE
    );
  } catch (existingError) {
    log.error({ err: existingError, blastId: id }, "Failed to check already-materialized sms_messages rows");
    return apiServiceUnavailable("Failed to check existing recipient rows");
  }
  const alreadyMaterialized = new Set(existingRows.map((r) => r.lead_id));

  const newSendable = audience.sendable.filter((r) => !alreadyMaterialized.has(r.leadId));
  const newSuppressed = audience.suppressed.filter((r) => !alreadyMaterialized.has(r.leadId));

  // Bulk-mint/read opt-out tokens for the full new-recipient set up front —
  // BLAST-F1-F2-FIX-BRIEF.md §F2. Replaces a per-recipient insert+select
  // round trip (getOrCreateOptOutToken via composeRecipientMessage): 16,000
  // recipients used to mean 32,000 sequential PostgREST calls, which timed
  // out the local connection pool (PGRST003) and, on Supabase hosted,
  // starves the app-wide PostgREST pool shared by every tenant. See
  // ensureOptOutTokens (optout.ts) for the chunking mechanics.
  const newRecipients = [...newSendable, ...newSuppressed];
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
    const composed = composeRecipientMessage(settings, blastRow.body, row, token);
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
    ...newSendable.map((r) => composeRow(r, "queued")),
    ...newSuppressed.map((r) => composeRow(r, "suppressed")),
  ];

  if (newRows.length > 0) {
    const materializeResult = await materializeInChunks(newRows, async (chunk) => db.from("sms_messages").insert(chunk), {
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

  // Full total across existing + newly-materialized queued rows — correct on
  // both a first send and a retry (not just the delta this call inserted).
  // Paginated: an unpaged select here silently caps at PostgREST's 1000-row
  // default (same class of bug fixed above for existingRows/EXISTING_ROWS_PAGE_SIZE)
  // — a real Admizz-scale blast (thousands of queued rows) would under-total
  // and under-reserve credits for the tail of the audience.
  let queuedTotalsRows: { estimated_credits: number | null }[];
  try {
    queuedTotalsRows = await fetchAllRows<{ estimated_credits: number | null }>(
      (offset, limit) =>
        db
          .from("sms_messages")
          .select("estimated_credits")
          .eq("blast_id", id)
          .eq("status", "queued")
          .order("id", { ascending: true })
          .range(offset, offset + limit - 1) as unknown as Promise<PageResult<{ estimated_credits: number | null }>>,
      EXISTING_ROWS_PAGE_SIZE
    );
  } catch (totalsError) {
    log.error({ err: totalsError, blastId: id }, "Failed to total queued sms_messages credits");
    return apiServiceUnavailable("Failed to total recipient credits");
  }
  const estimatedCredits = queuedTotalsRows.reduce((sum, r) => sum + (r.estimated_credits ?? 0), 0);

  // 4. Reserve — idempotent by ref_id (blastId), a retried step is a safe no-op.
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

  // 5. Move the campaign out of draft, only if it is still a draft, BEFORE any event: the job claims it from 'queued'.
  const { data: updated, error: updateError } = await db
    .from("sms_blasts")
    .update({
      status: sendAt ? "scheduled" : "queued",
      scheduled_for: sendAt ? sendAt.toISOString() : null,
      estimated_credits: estimatedCredits,
      reserved_credits: estimatedCredits,
      recipients_total: audience.sendable.length + audience.suppressed.length,
      recipients_suppressed: audience.suppressed.length,
      started_at: sendAt ? null : new Date().toISOString(),
    })
    .eq("id", id)
    .eq("status", "draft")
    .select("*")
    .maybeSingle();

  if (updateError) {
    log.error({ err: updateError, blastId: id }, "Failed to update blast status after send");
    return apiServiceUnavailable("Failed to start the campaign. Try again.");
  }
  if (!updated) return apiConflict("This campaign has already been sent or scheduled.");

  if (!sendAt) {
    try {
      await inngest.send({ name: "sms/blast.send", data: { tenantId: auth.tenantId, blastId: id } });
    } catch (err) {
      // Nothing will run it, so it goes back to draft (only if nothing has claimed or cancelled it meanwhile).
      await db.from("sms_blasts").update({ status: "draft", started_at: null }).eq("id", id).eq("status", "queued");
      throw err;
    }
  }

  log.info({ blastId: id, sendable: audience.sendable.length, suppressed: audience.suppressed.length, estimatedCredits, scheduledFor: sendAt }, "sms blast queued for send");

  return apiSuccess({ blast: updated, queued: audience.sendable.length, suppressed: audience.suppressed.length, reservedCredits: estimatedCredits });
}
