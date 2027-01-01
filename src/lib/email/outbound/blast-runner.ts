import { scopedClientForTenant } from "@/lib/supabase/scoped";
import { createServiceClient } from "@/lib/supabase/server";
import { SCHEDULE_MAX_LATE_MS } from "@/lib/outbound/schedule-time";
import { fetchAllRows, type PageResult } from "@/lib/supabase/paginate";
import { sendQueuedEmailBatch } from "@/lib/email/outbound/send";
import { buildUserAuthContext, buildUserAuthContextStrict } from "@/lib/api/auth";
import { isOwnerOrAdmin } from "@/lib/roles";
import { leadQueryScope } from "@/lib/api/permissions";
import { POSITION_ROUTE_MAP } from "@/industries/education-consultancy/features/new-leads-triage/position-routing";
import { resolveAudience, type AudienceRow } from "@/lib/email/outbound/audience";
import { composeRecipientEmail } from "@/lib/email/outbound/compose";
import { loadDesignedCampaign } from "@/lib/email/outbound/blast-design";
import type { TemplateWords } from "@/lib/email/template-words";
import { materializeInChunks, type ChunkWriteResult } from "@/lib/outbound/materialize-chunks";
import { isBulkEmailEnabledForTenant } from "@/lib/email/outbound/flag";
import { createNotifications, getTenantAdminRecipients, NotificationTypes } from "@/lib/notifications";
import { EMPTY_TREE, type FilterTree } from "@/lib/filters/types";
import { logger } from "@/lib/logger";

// Non-Inngest replacement for the old email-blast-send.ts Inngest function —
// migrated 2026-09-28 after the Zunkiree Labs Inngest account exceeded its
// Hobby-tier 50,000 executions/month cap (shared across every Inngest job in
// both staging and production), which silently blocked email-blast-send from
// ever running (blasts finalized 'failed' with zero recipients materialized
// because the function's first step never got to execute at all). See
// docs/SESSION-LOG.md's 2026-09-28 entry for the incident.
//
// Everything below except the orchestration shape is carried over unchanged
// from email-blast-send.ts — materializeBlastAudience, finalizeEmailBlast,
// computeBlastCounts, the batch-send loop, stranded-row reclaim, the daily-cap
// throttle handling, and every comment documenting why each piece of that
// logic exists (F1/F3/F4/F5/F6, docs/BLAST-FINDINGS-2026-09-06.md) still
// applies verbatim — only Inngest's step.run/step.sleep/step.sleepUntil
// wrapping and the durable event-based resume are gone, replaced by a plain
// async function driven by an in-process timer (src/instrumentation.ts) that
// re-invokes it every ~30s. The app runs as a single long-lived Node process
// per environment (Docker container, not serverless), so this doesn't need
// Inngest's distributed durability guarantees to be safe — DB row status is
// the only state that matters, and it survives a process restart exactly as
// it did before (the stranded-row reclaim logic already assumed a worker
// could crash mid-batch; a restarted process just picks it back up).
//
// senderId handling: send/route.ts stores the sender in scheduled_by (scheduled_for stays null, which is what marks
// a campaign as not scheduled) and calls processOneBlast() via Next's after(), which keeps running if the client
// disconnects. created_by is never used: see materializeBlastAudience.
//
// EDGEX-329: a queued campaign's list is finished once recipients_total > 0. Until then any run, including the timer
// after a restart or a database problem, carries on with the stored sender; 10 minutes on, it goes to whoever is
// saved. A send-now campaign with nothing saved by then is marked failed.

const MAX_RECIPIENTS_PER_CALL = 100;
const MATERIALIZE_STUCK_GRACE_MS = 5 * 60 * 1000;
const BETWEEN_BATCH_PACE_MS = 2000;
/** A list still unfinished after this long goes out to the people already saved. */
const LIST_DEADLINE_MS = 10 * 60 * 1000;
/** This many groups in a row saving nothing means the database is not taking writes. */
const DEAD_GROUPS_IN_ROW = 3;
const NOT_ADDED = "We could not add this person to the campaign.";
// Same rule as Outreach: a campaign more than a day late is not sent.

// Shown on the campaign itself and in the owners' notification; technical detail only goes to the log.
const REASONS = {
  late: "This missed its scheduled time by more than a day, so it was not sent.",
  noAccess: "The person who scheduled it no longer has access.",
  senderNoAccess: "The sender no longer has access to all leads.",
  bulkOff: "Bulk email is turned off for your company.",
  noMatch: "No leads matched the filter.",
  badFilter: "The filter is no longer valid. Check it and try again.",
  stopped: "The server stopped before the list was built.",
  other: "Something went wrong while building the list.",
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface BlastRow {
  id: string;
  tenant_id: string;
  scheduled_for: string | null;
  scheduled_by: string | null;
  name: string;
  status: string;
  recipients_total: number | null;
  started_at: string | null;
  from_name_override: string | null;
}

interface QueuedIdRow {
  id: string;
}

interface MessageStatusRow {
  status: string;
}

async function loadBatchIds(tenantId: string, blastId: string): Promise<string[]> {
  const db = await scopedClientForTenant(tenantId);
  const { data } = await db
    .from("email_messages")
    .select("id")
    .eq("source", "blast")
    .eq("source_id", blastId)
    .eq("status", "queued")
    .order("created_at", { ascending: true })
    .limit(MAX_RECIPIENTS_PER_CALL);
  return ((data ?? []) as unknown as QueuedIdRow[]).map((r) => r.id);
}

// F5 (docs/BLAST-FINDINGS-2026-09-06.md) — a row that was mid-send when its
// worker step crashed is left in 'sending' forever: loadBatchIds above only
// ever selects 'queued', so once the main loop runs out of queued rows it has
// no way to notice a stranded 'sending' row exists at all. Feed whatever's
// here back into sendQueuedEmailBatch, which already knows how to safely
// reclaim-or-permanently-fail a stranded row (§5.2 in send.ts).
async function loadStrandedSendingIds(tenantId: string, blastId: string): Promise<string[]> {
  const db = await scopedClientForTenant(tenantId);
  const { data } = await db
    .from("email_messages")
    .select("id")
    .eq("source", "blast")
    .eq("source_id", blastId)
    .eq("status", "sending")
    .order("created_at", { ascending: true })
    .limit(MAX_RECIPIENTS_PER_CALL);
  return ((data ?? []) as unknown as QueuedIdRow[]).map((r) => r.id);
}

interface BlastStatusRow {
  status: string;
}

interface BlastCounts {
  sent: number;
  failed: number;
  cancelled: number;
  suppressed: number;
  total: number;
}

// Live counts straight off email_messages — the source of truth. Shared by
// the throttle branch and finalize so a blast's recipients_* columns never
// lag what the per-row recipient table shows mid-flight.
export async function computeBlastCounts(tenantId: string, blastId: string): Promise<BlastCounts> {
  const db = await scopedClientForTenant(tenantId);
  const rows = await fetchAllRows<MessageStatusRow>((offset, limit) =>
    db
      .from("email_messages")
      .select("status")
      .eq("source", "blast")
      .eq("source_id", blastId)
      .order("id", { ascending: true })
      .range(offset, offset + limit - 1) as unknown as Promise<PageResult<MessageStatusRow>>
  );
  return {
    sent: rows.filter((r) => r.status === "sent" || r.status === "delivered").length,
    failed: rows.filter((r) => r.status === "failed" || r.status === "bounced").length,
    cancelled: rows.filter((r) => r.status === "cancelled").length,
    suppressed: rows.filter((r) => r.status === "suppressed").length,
    total: rows.length,
  };
}

// F-1 (SMS precedent, SMS-PHASE3A-FIXES-BRIEF.md): a blast the user already
// cancelled must NEVER be transitioned out of 'cancelled'. Rows left
// 'cancelled' by /cancel are counted separately from 'failed'.
export async function finalizeEmailBlast(
  tenantId: string,
  blastId: string
): Promise<{ finalStatus: string; sent: number; failed: number; cancelled: number; suppressed: number }> {
  const db = await scopedClientForTenant(tenantId);

  const { data: currentBlast } = await db.from("email_blasts").select("status").eq("id", blastId).maybeSingle();
  const wasCancelled = (currentBlast as unknown as BlastStatusRow | null)?.status === "cancelled";

  const { sent, failed, cancelled, suppressed, total } = await computeBlastCounts(tenantId, blastId);
  const unaccounted = total - (sent + failed + cancelled + suppressed);

  let finalStatus: string;
  if (wasCancelled) {
    finalStatus = "cancelled";
  } else if (unaccounted > 0) {
    logger.error(
      { tenantId, blastId, unaccounted, total, sent, failed, cancelled, suppressed },
      "[finalizeEmailBlast] rows unaccounted for at finalize time (still 'queued' or 'sending') — refusing to report a false 'sent'; marking partially_failed"
    );
    finalStatus = "partially_failed";
  } else if (failed === 0 && cancelled === 0) {
    finalStatus = "sent";
  } else if (sent === 0) {
    finalStatus = "failed";
  } else {
    finalStatus = "partially_failed";
  }

  await db
    .from("email_blasts")
    .update({
      status: finalStatus,
      recipients_sent: sent,
      recipients_failed: failed,
      recipients_suppressed: suppressed,
      completed_at: new Date().toISOString(),
    })
    .eq("id", blastId);

  return { finalStatus, sent, failed, cancelled, suppressed };
}

const MATERIALIZE_CHUNK_SIZE = 100;
const DEFAULT_MAX_RECIPIENTS_PER_BLAST = 2000;

interface BlastContentRow {
  subject_template: string;
  body_template: string;
  from_name_override: string | null;
  audience_filter: FilterTree | null;
  design: TemplateWords | null;
}

/** `error` is for the log; `reason` is the plain sentence shown on the campaign. */
export type MaterializeAudienceOutcome =
  | { ok: true; sendable: number; suppressed: number }
  /** `interrupted`: the list is not finished and a later pass continues it. */
  | { ok: false; error: string; reason: string; interrupted?: boolean };

interface SavedRow {
  lead_id: string | null;
  to_email: string;
  status: string;
}

/** The people already on the campaign's list. Throws when it cannot be read. */
async function loadSavedRows(tenantId: string, blastId: string): Promise<SavedRow[]> {
  const db = await scopedClientForTenant(tenantId);
  return fetchAllRows<SavedRow>((offset, limit) =>
    db
      .from("email_messages")
      .select("lead_id, to_email, status")
      .eq("source", "blast")
      .eq("source_id", blastId)
      .order("id", { ascending: true })
      .range(offset, offset + limit - 1) as unknown as Promise<PageResult<SavedRow>>
  );
}

/** Who in the audience is not saved yet, by person and by address: nobody gets the same campaign twice. */
function notSaved(rows: AudienceRow[], saved: SavedRow[]): AudienceRow[] {
  const leads = new Set(saved.map((r) => r.lead_id));
  const emails = new Set(saved.map((r) => r.to_email));
  return rows.filter((r) => !leads.has(r.leadId) && !emails.has(r.email));
}

/** Writes the "list is finished" mark (recipients_total > 0). False when it did not land. */
async function markListFinished(tenantId: string, blastId: string, rows: SavedRow[], failureReason?: string): Promise<boolean> {
  const db = await scopedClientForTenant(tenantId);
  const { error } = await db
    .from("email_blasts")
    .update({
      recipients_total: rows.length,
      recipients_suppressed: rows.filter((r) => r.status === "suppressed").length,
      ...(failureReason ? { failure_reason: failureReason } : {}),
    })
    .eq("id", blastId)
    .neq("status", "cancelled");
  if (error) logger.error({ tenantId, blastId, err: error }, "[blast-runner] could not mark the list as finished");
  return !error;
}

/**
 * Saves every row it can. A group that fails is split in half, down to one person, so one bad record leaves out only
 * itself. `stopped`: the database is not answering or not taking writes, so a later pass carries on.
 */
async function saveRows<T>(
  rows: T[],
  write: (chunk: T[]) => PromiseLike<ChunkWriteResult>,
  databaseAnswers: () => Promise<boolean>
): Promise<{ stopped: boolean; leftOut: T[] }> {
  const saves = async (chunk: T[]) => (await materializeInChunks(chunk, async (c) => write(c), { chunkSize: chunk.length })).ok;
  const halves = (chunk: T[]) => [chunk.slice(0, Math.ceil(chunk.length / 2)), chunk.slice(Math.ceil(chunk.length / 2))];
  const split = async (chunk: T[]): Promise<T[]> => {
    if (chunk.length === 0 || (await saves(chunk))) return [];
    if (chunk.length === 1) return chunk;
    const [first, second] = halves(chunk);
    return [...(await split(first)), ...(await split(second))];
  };

  const leftOut: T[] = [];
  let deadGroups = 0;
  for (let i = 0; i < rows.length; i += MATERIALIZE_CHUNK_SIZE) {
    const group = rows.slice(i, i + MATERIALIZE_CHUNK_SIZE);
    if (await saves(group)) {
      deadGroups = 0;
      continue;
    }
    if (!(await databaseAnswers())) return { stopped: true, leftOut };
    let failed = group;
    if (group.length > 1) {
      const [first, second] = halves(group);
      failed = [...(await split(first)), ...(await split(second))];
    }
    leftOut.push(...failed);
    deadGroups = failed.length === group.length ? deadGroups + 1 : 0;
    if (deadGroups >= DEAD_GROUPS_IN_ROW) return { stopped: true, leftOut };
  }
  return { stopped: false, leftOut };
}

// Re-resolves the audience, enforces the recipient cap, and materializes every
// email_messages row. People already saved are skipped (and the writes are ON
// CONFLICT DO NOTHING), so calling this again on an unfinished list continues it.
// `strict` (scheduled campaigns): a failed read throws, so the next pass retries instead of failing the campaign.
export async function materializeBlastAudience(
  tenantId: string,
  blastId: string,
  senderId: string,
  { strict = false } = {}
): Promise<MaterializeAudienceOutcome> {
  const db = await scopedClientForTenant(tenantId);

  const { data: blastData, error: blastError } = await db
    .from("email_blasts")
    .select("subject_template, body_template, from_name_override, audience_filter, design")
    .eq("id", blastId)
    .maybeSingle();
  if (blastError && strict) throw new Error(`could not read the campaign: ${blastError.message}`);
  const blast = blastData as unknown as BlastContentRow | null;
  if (!blast) return { ok: false, error: "blast not found at materialize time", reason: REASONS.other };

  const auth = await (strict ? buildUserAuthContextStrict : buildUserAuthContext)(senderId, tenantId);
  if (!auth) return { ok: false, error: "could not resolve the sender's permissions for this tenant", reason: REASONS.senderNoAccess };

  const poolSlug =
    auth.industryId === "education_consultancy" && auth.positionSlug && auth.branchId
      ? (POSITION_ROUTE_MAP[auth.positionSlug] ?? null)
      : null;
  const scope = leadQueryScope(auth.permissions, auth.userId, auth.branchId, poolSlug);
  if (scope.restrictToSelf || scope.branchId) {
    return { ok: false, error: "sender has a restricted lead-visibility scope — cannot safely resolve audience in the background", reason: REASONS.senderNoAccess };
  }

  const service = await createServiceClient();
  const audienceResult = await resolveAudience(auth, blast.audience_filter ?? EMPTY_TREE, { user: service, service, db });
  if (!audienceResult.ok) {
    return { ok: false, error: `audience filter is no longer valid: ${JSON.stringify(audienceResult.errors)}`, reason: REASONS.badFilter };
  }
  const { audience } = audienceResult;

  const saved = await loadSavedRows(tenantId, blastId);
  if (audience.sendable.length === 0 && audience.suppressed.length === 0 && saved.length === 0) {
    return { ok: false, error: "no sendable recipients matched this blast's audience filter", reason: REASONS.noMatch };
  }

  const { data: settingsRow, error: settingsError } = await db.from("tenant_email_settings").select("max_recipients_per_blast").maybeSingle();
  if (settingsError && strict) throw new Error(`could not read the recipient limit: ${settingsError.message}`);
  const maxRecipientsPerBlast =
    (settingsRow as { max_recipients_per_blast?: number } | null)?.max_recipients_per_blast ?? DEFAULT_MAX_RECIPIENTS_PER_BLAST;
  // The limit holds for the whole campaign: on a second pass the filter may match new people.
  const toSave = { sendable: notSaved(audience.sendable, saved), suppressed: notSaved(audience.suppressed, saved) };
  const people = saved.filter((r) => r.status !== "suppressed").length + toSave.sendable.length;
  if (people > maxRecipientsPerBlast) {
    return {
      ok: false,
      error: `audience (${people}) exceeds the ${maxRecipientsPerBlast}-recipient cap for this tenant`,
      reason: `This matched ${people} people, more than the limit of ${maxRecipientsPerBlast} per campaign.`,
    };
  }

  // The company's name and brand go into every email and cannot be taken back, so a failed read stops the build.
  // Scheduled: throw, and the next pass retries. Send now has no sender to retry with, so it ends as not sent.
  let tenantName: string | undefined;
  let designed: Awaited<ReturnType<typeof loadDesignedCampaign>> | null = null;
  try {
    const { data: tenantRow, error: tenantError } = await db.raw().from("tenants").select("name").eq("id", tenantId).maybeSingle();
    if (tenantError) throw new Error(`could not read the company: ${tenantError.message}`);
    tenantName = (tenantRow as { name?: string } | null)?.name;
    if (blast.design) designed = await loadDesignedCampaign(tenantId, blast.design, { throwOnReadError: true });
  } catch (err) {
    if (strict) throw err;
    return { ok: false, error: err instanceof Error ? err.message : String(err), reason: REASONS.other };
  }

  function toRow(row: AudienceRow, status: "queued" | "suppressed") {
    const composed = composeRecipientEmail(blast!.subject_template, blast!.body_template, row.lead, tenantName, designed);
    return {
      lead_id: row.leadId,
      source: "blast" as const,
      source_id: blastId,
      to_email: row.email,
      to_email_stored: row.lead.email != null ? String(row.lead.email) : null,
      subject: composed.subject,
      body_html: composed.bodyHtml,
      status,
    };
  }

  const newRows = [...toSave.sendable.map((r) => toRow(r, "queued")), ...toSave.suppressed.map((r) => toRow(r, "suppressed"))];
  const write = (chunk: Record<string, unknown>[]) => db.from("email_messages").upsert(chunk, { onConflict: "source_id,lead_id", ignoreDuplicates: true });
  const databaseAnswers = async () =>
    !(await db.from("email_messages").select("status").eq("source", "blast").eq("source_id", blastId).order("id", { ascending: true }).range(0, 0)).error;

  const interrupted = (error: string) => ({ ok: false as const, interrupted: true, error, reason: REASONS.other });
  const { stopped, leftOut } = await saveRows(newRows, write, databaseAnswers);
  if (stopped) return interrupted("the database stopped taking the list");

  // One more try each (a short problem may have passed), then a 'failed' row so the person shows on the campaign.
  for (const row of leftOut) {
    if (!(await write([row])).error) continue;
    const { error } = await write([{ ...row, body_html: "", status: "failed", error_message: NOT_ADDED }]);
    logger.error({ tenantId, blastId, leadId: row.lead_id, err: error }, "[materializeBlastAudience] left a person out of the campaign");
  }

  const committed = await loadSavedRows(tenantId, blastId);
  if (committed.length === 0) return { ok: false, error: "no recipient row could be saved", reason: REASONS.other };
  if (!(await markListFinished(tenantId, blastId, committed))) return interrupted("could not mark the list as finished");

  const suppressed = committed.filter((r) => r.status === "suppressed").length;
  return { ok: true, sendable: committed.length - suppressed, suppressed };
}

/** The list did not finish in time: it goes out to the people already saved, and the campaign says how many are missing. */
async function closeUnfinishedList(tenantId: string, blastId: string, senderId: string | null | undefined, saved: SavedRow[]): Promise<boolean> {
  let missing: number | null = null;
  try {
    const db = await scopedClientForTenant(tenantId);
    const { data } = await db.from("email_blasts").select("audience_filter").eq("id", blastId).maybeSingle();
    const auth = senderId ? await buildUserAuthContext(senderId, tenantId) : null;
    if (auth && data) {
      const service = await createServiceClient();
      const filter = (data as unknown as { audience_filter: FilterTree | null }).audience_filter ?? EMPTY_TREE;
      const result = await resolveAudience(auth, filter, { user: service, service, db });
      if (result.ok) missing = notSaved([...result.audience.sendable, ...result.audience.suppressed], saved).length;
    }
  } catch (err) {
    logger.error({ tenantId, blastId, err }, "[blast-runner] could not count the people missing from the list");
  }
  const reason =
    missing === 0
      ? undefined
      : `${missing === null ? "Some" : missing.toLocaleString("en-US")} ${missing === 1 ? "person was" : "people were"} not added to this campaign, because saving the list did not finish.`;
  return markListFinished(tenantId, blastId, saved, reason);
}

export interface ProcessOneBlastOutcome {
  blastId: string;
  skipped?: boolean;
  parked?: boolean;
  failed?: boolean | number;
  throttled?: boolean;
  reason?: string;
  finalStatus?: string;
  sent?: number;
  cancelled?: number;
  suppressed?: number;
}

// Marks a campaign failed before any email exists, and tells owners and admins when it was a scheduled one
// (nobody is watching the screen for it).
async function failBeforeSending(
  tenantId: string,
  blast: { id: string; name: string; scheduled_for: string | null },
  reason: string
): Promise<void> {
  const db = await scopedClientForTenant(tenantId);
  const update = db
    .from("email_blasts")
    .update({ status: "failed", recipients_total: 0, failure_reason: reason, completed_at: new Date().toISOString() })
    .eq("id", blast.id)
    .neq("status", "cancelled");
  if (!blast.scheduled_for) {
    await update;
    return;
  }
  const { data } = await update.select("id");
  if (!((data ?? []) as unknown[]).length) return; // cancelled meanwhile

  const userIds = await getTenantAdminRecipients(await createServiceClient(), tenantId);
  await createNotifications(
    userIds.map((userId) => ({
      tenantId,
      userId,
      type: NotificationTypes.EMAIL_CAMPAIGN_FAILED,
      title: "Campaign not sent",
      message: `"${blast.name}" was not sent. ${reason}`,
      link: `/email-campaigns/${blast.id}`,
    }))
  );
}

/** Why a scheduled campaign may no longer go out, checked again just before its list is built. */
async function scheduledBlocker(
  tenantId: string,
  blast: { scheduled_for: string; scheduled_by: string | null }
): Promise<string | null> {
  // Measured now, not at the claim: nothing has been emailed yet, and this also ends the retries of a list that keeps failing.
  if (Date.now() - new Date(blast.scheduled_for).getTime() > SCHEDULE_MAX_LATE_MS) return REASONS.late;
  if (!(await isBulkEmailEnabledForTenant(tenantId, { throwOnReadError: true }))) return REASONS.bulkOff;
  const auth = blast.scheduled_by ? await buildUserAuthContextStrict(blast.scheduled_by, tenantId) : null;
  if (!auth || !isOwnerOrAdmin(auth.role)) return REASONS.noAccess;
  return null;
}

// In-process guard against two overlapping runs working the same blast at
// once — the plain-process replacement for Inngest's
// concurrency: [{ key: "event.data.tenantId", limit: 1 }]. A large blast
// (hundreds+ recipients) takes minutes to send (rate-limited well under
// Resend's cap), which is longer than the periodic scan's 30s cycle — without
// this guard, the scan would start a SECOND concurrent send loop on the same
// blast while the immediate post-Send call (send/route.ts's after()) is still
// running the first one, and nothing stops the two loops from both grabbing
// the same 'queued' row before either marks it 'sending' — a real
// double-send risk. Lives here (inside processOneBlast itself, not in
// runEmailBlastQueue) specifically so it protects BOTH callers — the
// immediate after() call and the periodic scan — not just the scan alone.
// Sufficient because the app runs as a single Node process per environment
// (same assumption already relied on by rate-limit.ts's in-process Resend
// limiter).
// On globalThis: the production build loads this module once for the Send route and again for the timer.
const g = globalThis as unknown as { __edgexEmailBlastsInFlight?: Set<string> };
const inFlightBlastIds = (g.__edgexEmailBlastsInFlight ??= new Set<string>());

// The plain-async replacement for email-blast-send.ts's Inngest handler body.
// Drives one blast from wherever it currently is to its next pause point
// (materialized-and-parked-for-schedule / throttled / terminal).
//
// senderId is only ever present on the immediate post-Send call from
// send/route.ts (via after()) — see this file's header comment. The periodic
// cross-tenant scan never passes one.
export async function processOneBlast(tenantId: string, blastId: string, senderId?: string): Promise<ProcessOneBlastOutcome> {
  if (inFlightBlastIds.has(blastId)) {
    return { blastId, skipped: true, reason: "already being processed by another in-flight call" };
  }
  inFlightBlastIds.add(blastId);
  try {
    return await processOneBlastLocked(tenantId, blastId, senderId);
  } finally {
    inFlightBlastIds.delete(blastId);
  }
}

async function processOneBlastLocked(tenantId: string, blastId: string, senderId?: string): Promise<ProcessOneBlastOutcome> {
  const db = await scopedClientForTenant(tenantId);

  const { data } = await db
    .from("email_blasts")
    .select("id, name, scheduled_for, scheduled_by, status, recipients_total, started_at, from_name_override")
    .eq("id", blastId)
    .maybeSingle();
  const blast = data as unknown as (Omit<BlastRow, "tenant_id"> & { tenant_id?: string }) | null;
  if (!blast) return { blastId, skipped: true, reason: "blast not found" };
  const sendOptions = { capCaller: "blast" as const, fromName: blast.from_name_override };

  if (blast.status === "cancelled") {
    const strandedIds = await loadStrandedSendingIds(tenantId, blastId);
    if (strandedIds.length > 0) {
      await sendQueuedEmailBatch(tenantId, strandedIds, sendOptions);
      logger.info({ tenantId, blastId, strandedCount: strandedIds.length }, "[blast-runner] reclaimed row(s) stranded in 'sending' on an already-cancelled blast");
    }
    const outcome = await finalizeEmailBlast(tenantId, blastId);
    return { blastId, ...outcome };
  }

  if (!["queued", "sending", "throttled"].includes(blast.status)) {
    return { blastId, skipped: true, reason: `status '${blast.status}' is not ours to process` };
  }

  // Queued and the list is not finished (recipients_total is the mark): finish it, or after the deadline close it.
  if (blast.status === "queued" && !((blast.recipients_total ?? 0) > 0)) {
    // The sender is stored on the campaign, so any run (also after a restart) can build its list.
    const sender = blast.scheduled_for ? blast.scheduled_by : (senderId ?? blast.scheduled_by);
    const saved = await loadSavedRows(tenantId, blastId);
    const age = (since: string | null) => Date.now() - (since ? new Date(since).getTime() : 0);
    const pastDeadline = age(blast.scheduled_for ?? blast.started_at) >= LIST_DEADLINE_MS;

    if (saved.length > 0 && pastDeadline && !(blast.scheduled_for && age(blast.scheduled_for) > SCHEDULE_MAX_LATE_MS)) {
      if (!(await closeUnfinishedList(tenantId, blastId, sender, saved))) {
        return { blastId, skipped: true, reason: "could not mark the list as finished" };
      }
    } else {
      if (blast.scheduled_for) {
        const blocker = await scheduledBlocker(tenantId, { ...blast, scheduled_for: blast.scheduled_for });
        if (blocker) {
          await failBeforeSending(tenantId, blast, blocker);
          logger.error({ tenantId, blastId, reason: blocker }, "[blast-runner] scheduled blast not sent");
          return { blastId, failed: true, reason: blocker };
        }
      }
      // Send now with nothing saved by the deadline is not started over by the timer. Without a stored sender only
      // the immediate post-Send call can build, so it gets a shorter grace period.
      const gaveUp =
        !blast.scheduled_for && !senderId && saved.length === 0 && (pastDeadline || (!sender && age(blast.started_at) >= MATERIALIZE_STUCK_GRACE_MS));
      if (gaveUp) {
        await failBeforeSending(tenantId, blast, REASONS.stopped);
        logger.error({ tenantId, blastId }, "[blast-runner] blast never materialized within the grace period — marked failed");
        return { blastId, failed: true, reason: "materialize never completed" };
      }
      if (!sender) return { blastId, skipped: true, reason: "awaiting materialize from the immediate post-send call" };

      // With rows already saved, a failed read must be retried, never turn the campaign into 'not sent'.
      const strict = !!blast.scheduled_for || saved.length > 0;
      const materializeOutcome = await materializeBlastAudience(tenantId, blastId, sender, { strict });

      // Race guard: a /cancel call can land while materialize was in flight.
      // /cancel only flips rows already 'queued' at the moment it runs, so rows
      // just written above wouldn't have been touched by it — reclaim them here.
      const { data: postMaterializeBlast } = await db.from("email_blasts").select("status").eq("id", blastId).maybeSingle();
      if ((postMaterializeBlast as { status?: string } | null)?.status === "cancelled") {
        await db.from("email_messages").update({ status: "cancelled" }).eq("source", "blast").eq("source_id", blastId).eq("status", "queued");
        const outcome = await finalizeEmailBlast(tenantId, blastId);
        return { blastId, ...outcome };
      }

      if (!materializeOutcome.ok) {
        if (materializeOutcome.interrupted) {
          logger.error({ tenantId, blastId, error: materializeOutcome.error }, "[blast-runner] list not finished — the next pass continues it");
          return { blastId, skipped: true, reason: materializeOutcome.error };
        }
        await failBeforeSending(tenantId, blast, materializeOutcome.reason);
        logger.error({ tenantId, blastId, error: materializeOutcome.error }, "[blast-runner] failed to materialize audience — blast marked failed");
        return { blastId, failed: true, reason: materializeOutcome.error };
      }
    }
  }

  // Scheduled send: not due yet — leave it queued/materialized, re-check on
  // the next tick instead of blocking this one.
  if (blast.scheduled_for && new Date(blast.scheduled_for).getTime() > Date.now()) {
    return { blastId, parked: true, reason: "scheduled for later" };
  }

  await db.from("email_blasts").update({ status: "sending" }).eq("id", blastId).in("status", ["queued", "throttled"]);

  let totalSent = 0;
  let totalFailed = 0;
  let totalSuppressed = 0;

  for (;;) {
    const ids = await loadBatchIds(tenantId, blastId);
    if (ids.length === 0) break;

    const result = await sendQueuedEmailBatch(tenantId, ids, sendOptions);
    totalSent += result.sent;
    totalFailed += result.failed;
    totalSuppressed += result.suppressed;

    // §6: hitting the daily cap is a first-class state, not a stop reason.
    // Remaining rows stay 'queued'; mark 'throttled' and stop this tick — the
    // next timer tick after the cap resets (UTC midnight) naturally resumes,
    // since the periodic scan's query includes 'throttled'.
    if (result.throttled > 0) {
      const counts = await computeBlastCounts(tenantId, blastId);
      await db
        .from("email_blasts")
        .update({ status: "throttled", recipients_sent: counts.sent, recipients_failed: counts.failed, recipients_suppressed: counts.suppressed })
        .eq("id", blastId)
        .neq("status", "cancelled");

      const { data: cancelCheck } = await db.from("email_blasts").select("status").eq("id", blastId).maybeSingle();
      if ((cancelCheck as unknown as BlastStatusRow | null)?.status === "cancelled") break;

      logger.info(
        { tenantId, blastId, sent: totalSent, failed: totalFailed, suppressed: totalSuppressed },
        "[blast-runner] daily cap reached — throttled, will resume after reset"
      );
      return { blastId, throttled: true, reason: "daily cap reached", sent: totalSent, failed: totalFailed, suppressed: totalSuppressed };
    }

    if (ids.length === MAX_RECIPIENTS_PER_CALL) {
      await sleep(BETWEEN_BATCH_PACE_MS);
    }
  }

  const strandedIds = await loadStrandedSendingIds(tenantId, blastId);
  if (strandedIds.length > 0) {
    const reclaimResult = await sendQueuedEmailBatch(tenantId, strandedIds, sendOptions);
    totalSent += reclaimResult.sent;
    totalFailed += reclaimResult.failed;
    totalSuppressed += reclaimResult.suppressed;
    logger.info({ tenantId, blastId, strandedCount: strandedIds.length, reclaimed: reclaimResult }, "[blast-runner] reclaimed row(s) stranded in 'sending' from a prior crashed run");
  }

  // Rows still waiting or in flight: stay 'sending' and let a later pass finish (the 15-minute reclaim ends it).
  const counts = await computeBlastCounts(tenantId, blastId);
  if (counts.total > counts.sent + counts.failed + counts.cancelled + counts.suppressed) {
    const { data: current } = await db.from("email_blasts").select("status").eq("id", blastId).maybeSingle();
    if ((current as unknown as BlastStatusRow | null)?.status !== "cancelled") {
      await db
        .from("email_blasts")
        .update({ recipients_sent: counts.sent, recipients_failed: counts.failed, recipients_suppressed: counts.suppressed })
        .eq("id", blastId)
        .neq("status", "cancelled");
      return { blastId, skipped: true, reason: "some emails are still in flight", sent: totalSent };
    }
  }

  const outcome = await finalizeEmailBlast(tenantId, blastId);
  return { blastId, ...outcome };
}

interface DiscoveredBlastRow {
  id: string;
  tenant_id: string;
}

interface DueBlastRow {
  id: string;
  tenant_id: string;
  name: string;
  scheduled_for: string;
  scheduled_by: string | null;
}

// Starts every scheduled campaign that is due. The claim is one conditional update, so only one run can take it,
// and a cancel or a change of time that landed first wins.
async function startDueBlasts(service: Awaited<ReturnType<typeof createServiceClient>>): Promise<number> {
  const now = new Date().toISOString();
  const { data, error } = await service
    .from("email_blasts")
    .select("id, tenant_id, name, scheduled_for, scheduled_by")
    .eq("status", "scheduled")
    .lte("scheduled_for", now)
    .is("deleted_at", null);
  if (error) {
    logger.error({ err: error }, "[blast-runner] failed to scan for due scheduled blasts");
    return 0;
  }

  let started = 0;
  for (const row of (data ?? []) as unknown as DueBlastRow[]) {
    try {
      const db = await scopedClientForTenant(row.tenant_id);
      const { data: claimed } = await db
        .from("email_blasts")
        .update({ status: "queued", started_at: new Date().toISOString() })
        .eq("id", row.id)
        .eq("status", "scheduled")
        .lte("scheduled_for", now)
        .select("id")
        .maybeSingle();
      if (!claimed) continue;
      started += 1;
      await processOneBlast(row.tenant_id, row.id, row.scheduled_by ?? undefined);
    } catch (err) {
      logger.error({ err, tenantId: row.tenant_id, blastId: row.id }, "[blast-runner] failed to start a scheduled blast");
    }
  }
  return started;
}

// Called on a ~30s interval by src/instrumentation.ts. Cross-tenant scan for
// any blast that needs work right now — freshly queued, mid-send, or
// throttled-and-maybe-past-reset. Never passes a senderId (see
// processOneBlast's header comment) — a freshly queued, never-materialized
// blast is handled by the immediate post-Send call instead, with this scan
// as the loud-failure safety net if that call never completed. Safe to fire
// on a blast the immediate after() call is still actively working —
// processOneBlast's own inFlightBlastIds guard (see its header comment) skips
// it rather than double-processing.
export async function runEmailBlastQueue(): Promise<{ processed: number }> {
  const service = await createServiceClient();
  const started = await startDueBlasts(service);
  const { data, error } = await service
    .from("email_blasts")
    .select("id, tenant_id")
    .in("status", ["queued", "sending", "throttled"]);

  if (error) {
    logger.error({ err: error }, "[blast-runner] failed to scan for blasts needing work");
    return { processed: started };
  }

  const rows = (data ?? []) as unknown as DiscoveredBlastRow[];
  let processed = started;

  for (const row of rows) {
    try {
      await processOneBlast(row.tenant_id, row.id);
      processed += 1;
    } catch (err) {
      logger.error({ err, tenantId: row.tenant_id, blastId: row.id }, "[blast-runner] processOneBlast threw during periodic scan");
    }
  }

  return { processed };
}
