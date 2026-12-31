/**
 * Lead merge primitive — used by the manual-merge API, the undo API, and the backfill script.
 *
 * Hard rules:
 *   • No data loss: absorbed lead's field values are preserved in a synthesized
 *     lead_submissions row before the lead is soft-deleted.
 *   • Full reversibility: every re-pointed FK row ID is stored in lead_merges.repointed_ids,
 *     field changes stored as {old, new} in lead_merges.field_patch, so undo() reverses precisely.
 *   • Never merges converted leads (converted_at IS NOT NULL).
 *   • Every write is checked. A failure puts back what was moved and leaves the other lead visible.
 *   • Never messages a lead or starts a message plan; a stopped plan stays stopped, also after undo.
 *
 * TODO(atomicity): consider plpgsql RPC — see B1 fixup brief #4.
 * Currently: lead_merges row is inserted first (empty) so a partial failure always leaves an
 * inspectable record; finalized via UPDATE after all FK re-pointing + field merge + soft-delete.
 * True atomicity requires a Postgres function — decision reserved for Opus/Sadin.
 */

import { createServiceClient } from "@/lib/supabase/server";
import { recordSubmission, resolveFormName, emitSubmissionAudit, touchLastActivity } from "./dedup";
import { createAuditLog, emitEvent } from "@/lib/api/audit";
import {
  upsertThreadNotification,
  getTenantAdminRecipients,
  NotificationTypes,
} from "@/lib/notifications";
import { buildMergePatch, isFurtherAlong, sameValue, type FunnelList } from "./merge-rules";
import { logger } from "@/lib/logger";
import type { Lead } from "@/types/database";

type SupabaseServiceClient = Awaited<ReturnType<typeof createServiceClient>>;

export interface MergeLeadsParams {
  tenantId: string;
  canonicalId: string;
  absorbedId: string;
  mergedBy: string | null;       // auth.userId — null for backfill
  source: "manual" | "backfill";
  requestId?: string;
}

export interface MergeResult {
  canonicalId: string;
  mergeId: string;
  repointedCounts: Record<string, number>;
}

// ── helpers ────────────────────────────────────────────────────────────────

type Row = Record<string, unknown>;
type Result = { data: unknown; error: { message: string } | null };

/** Every read and write goes through this: a failed one must stop the merge, never pass silently. */
async function run<T = Row[]>(query: PromiseLike<Result>, what: string): Promise<T> {
  const { data, error } = await query;
  if (error) throw new Error(`lead merge: ${what} failed: ${error.message}`);
  return data as T;
}

/** The one list of records that follow a lead. Merge, rollback and undo all read it. */
const LEAD_TABLES: { table: string; column?: "entity_id"; key?: "token"; noTenant?: true }[] = [
  { table: "lead_submissions" },
  { table: "lead_notes", noTenant: true },
  { table: "lead_checklists" },
  { table: "lead_activities" },
  { table: "tasks" },
  { table: "email_threads" },
  { table: "conversations" }, // a chat left on the absorbed lead points at a lead nobody can open (EDGEX-307)
  { table: "audit_logs", column: "entity_id" },
  { table: "events", column: "entity_id" },
  { table: "lead_insights" },
  // student work
  { table: "applications" },
  { table: "lead_consents" },
  { table: "class_enrollments" },
  { table: "applicant_documents" },
  { table: "applicant_document_chunks" },
  { table: "applicant_document_extractions" },
  { table: "lead_test_scores" },
  { table: "lead_work_experience" },
  { table: "lead_references" },
  // people and history (collaborators are copied, not moved: see below)
  { table: "lead_branches" },
  { table: "lead_assignment_history" },
  { table: "lead_move_log" },
  // messages
  { table: "email_messages" },
  { table: "email_suppressions" },
  { table: "email_unsubscribe_tokens", key: "token" },
  { table: "automation_email_log" },
  { table: "sms_messages" },
  { table: "sms_suppressions" },
  { table: "sms_optout_tokens", key: "token" },
  { table: "sequence_enrollments" },
  { table: "sequence_enrollment_queue" },
  { table: "sequence_step_drafts" },
  { table: "lead_auto_enroll_optouts" },
  // other
  { table: "ai_drafts" },
  { table: "investor_commitments" },
];
// Left where they are: lead_assignment_decisions (one per lead, how that lead was first routed),
// sequence_bulk_enrollment_items (a run's record; the runner skips deleted leads), lead_nudges (past reminders).

type LeadTable = (typeof LEAD_TABLES)[number];

/** All of a lead's rows in one table, past the database's 1,000-row page. */
async function leadRows(supabase: SupabaseServiceClient, t: LeadTable, tenantId: string, leadId: string, columns = ""): Promise<Row[]> {
  const key = t.key ?? "id";
  const rows: Row[] = [];
  for (let from = 0; ; from += 1000) {
    let q = supabase.from(t.table).select(columns ? `${key}, ${columns}` : key).eq(t.column ?? "lead_id", leadId);
    if (t.column) q = q.eq("entity_type", "lead");
    if (!t.noTenant) q = q.eq("tenant_id", tenantId);
    const page = await run<Row[]>(q.order(key).range(from, from + 999) as unknown as PromiseLike<Result>, `reading ${t.table}`);
    rows.push(...(page ?? []));
    if ((page?.length ?? 0) < 1000) return rows;
  }
}

/** Updates rows by id, in batches so the request stays short. */
async function updateRows(
  supabase: SupabaseServiceClient,
  t: LeadTable,
  tenantId: string,
  ids: string[],
  patch: Row,
  onlyOnLead?: string,
): Promise<void> {
  for (let i = 0; i < ids.length; i += 200) {
    let q = supabase.from(t.table).update(patch).in(t.key ?? "id", ids.slice(i, i + 200));
    if (!t.noTenant) q = q.eq("tenant_id", tenantId);
    if (onlyOnLead) q = q.eq(t.column ?? "lead_id", onlyOnLead);
    await run(q, `updating ${t.table}`);
  }
}

const tableOf = (name: string): LeadTable => LEAD_TABLES.find((t) => t.table === name) ?? { table: name };

async function loadLead(supabase: SupabaseServiceClient, id: string): Promise<Lead | null> {
  return run<Lead | null>(supabase.from("leads").select("*").eq("id", id).maybeSingle(), "reading the lead");
}

/** What a merge did, as kept in lead_merges: enough to put all of it back. */
interface MergeRecord {
  id: string;
  tenant_id: string;
  canonical_id: string;
  absorbed_id: string;
  field_patch: Record<string, { old: unknown; new: unknown }>;
  repointed_ids: Record<string, string[]>;
  synthesized_submission_id: string | null;
}

/** Puts a whole or half-finished merge back. Old merge records only hold the older keys and undo as before. */
async function restore(supabase: SupabaseServiceClient, m: MergeRecord): Promise<void> {
  const { tenant_id: tenantId, canonical_id: canonicalId, absorbed_id: absorbedId } = m;
  const rids = m.repointed_ids ?? {};

  // Only rows still on the surviving lead: one relinked since the merge is someone's choice, and stays.
  // One table failing must not leave the others moved, so try them all and report at the end.
  const failed: unknown[] = [];
  for (const t of [...LEAD_TABLES].reverse()) {
    const ids = rids[t.table];
    if (!ids?.length) continue;
    await updateRows(supabase, t, tenantId, ids, { [t.column ?? "lead_id"]: absorbedId }, canonicalId).catch((err) => failed.push(err));
  }
  // lead_insights_deleted and lead_duplicate_suggestions are regenerable and not restored.

  if (rids.lead_branches_origin_cleared?.length) {
    await updateRows(supabase, tableOf("lead_branches"), tenantId, rids.lead_branches_origin_cleared, { is_origin: true });
  }
  if (rids.lead_consents_cancelled?.length) {
    await updateRows(supabase, tableOf("lead_consents"), tenantId, rids.lead_consents_cancelled, { deleted_at: null });
  }

  if (m.synthesized_submission_id) {
    await run(supabase.from("lead_submissions").delete().eq("id", m.synthesized_submission_id), "removing the merge's submission");
    // Also its timeline entry, or merging again leaves a stale duplicate.
    await run(
      supabase
        .from("audit_logs")
        .delete()
        .eq("entity_id", canonicalId)
        .eq("action", "lead.submission")
        .filter("changes->submission_id->>new", "eq", m.synthesized_submission_id),
      "removing the merge's history entry",
    );
  }

  // Restore an old value only while the lead still holds what the merge set, so later edits survive.
  const current = (await loadLead(supabase, canonicalId)) as unknown as Row | null;
  const revert: Row = {};
  for (const [key, change] of Object.entries(m.field_patch ?? {})) {
    if (current && sameValue(current[key], change.new)) revert[key] = change.old;
  }
  if (Object.keys(revert).length > 0) {
    await run(supabase.from("leads").update(revert).eq("id", canonicalId).eq("tenant_id", tenantId), "restoring the kept lead");
  }

  if (rids.lead_collaborators_added?.length) {
    let q = supabase.from("lead_collaborators").delete().in("id", rids.lead_collaborators_added).eq("tenant_id", tenantId);
    const assignee = (revert.assigned_to ?? current?.assigned_to) as string | null | undefined;
    if (assignee) q = q.neq("user_id", assignee); // the assignee is always a collaborator
    await run(q, "removing added collaborators");
  }

  // Last, after the kept lead gave back the email: two live leads cannot share one.
  await run(
    supabase.from("leads").update({ deleted_at: null, merged_into: null }).eq("id", absorbedId).eq("tenant_id", tenantId),
    "bringing back the merged lead",
  );
  if (failed.length) throw failed[0];
}

// ── mergeLeads ─────────────────────────────────────────────────────────────
export async function mergeLeads(
  supabase: SupabaseServiceClient,
  params: MergeLeadsParams
): Promise<MergeResult> {
  const { tenantId, canonicalId, absorbedId, mergedBy, source, requestId } = params;

  // ── 1. Load + validate both leads ──────────────────────────────────────
  const [canonical, absorbed] = await Promise.all([
    loadLead(supabase, canonicalId),
    loadLead(supabase, absorbedId),
  ]);

  if (!canonical) throw new Error(`mergeLeads: canonical lead ${canonicalId} not found`);
  if (!absorbed) throw new Error(`mergeLeads: absorbed lead ${absorbedId} not found`);

  if (canonical.tenant_id !== tenantId || absorbed.tenant_id !== tenantId) {
    throw new Error("mergeLeads: both leads must belong to the same tenant");
  }
  if (canonicalId === absorbedId) {
    throw new Error("mergeLeads: canonicalId and absorbedId must be different");
  }
  if (canonical.deleted_at !== null) {
    throw new Error("mergeLeads: canonical lead is already deleted");
  }
  if (absorbed.deleted_at !== null) {
    throw new Error("mergeLeads: absorbed lead is already deleted");
  }
  if (canonical.converted_at !== null) {
    throw new Error("mergeLeads: cannot merge a converted lead (canonical)");
  }
  if (absorbed.converted_at !== null) {
    throw new Error("mergeLeads: cannot merge a converted lead (absorbed)");
  }

  // Which lead is further along decides stage, owner and whose values win. Decided here, never by the browser.
  const listIds = [canonical.list_id, absorbed.list_id].filter(Boolean) as string[];
  const lists = listIds.length
    ? await run<FunnelList[]>(
        supabase.from("lead_lists").select("id, slug, sort_order, is_archive, is_staging").eq("tenant_id", tenantId).in("id", listIds),
        "reading the lead stages",
      )
    : [];
  const otherIsFurther = isFurtherAlong(absorbed, canonical, lists ?? []);
  const patch = buildMergePatch(canonical, absorbed, otherIsFurther);
  const canonicalMap = canonical as unknown as Row;
  const fieldPatch: MergeRecord["field_patch"] = {};
  for (const key of Object.keys(patch)) fieldPatch[key] = { old: canonicalMap[key] ?? null, new: patch[key] };

  // ── 2. Insert lead_merges row first (empty) — pragmatic atomicity fallback ──
  // A partial failure during re-pointing always leaves a durable, inspectable record.
  // TODO(atomicity): consider plpgsql RPC — see B1 fixup brief #4.
  const { data: mergeRowInit, error: mergeInitErr } = await supabase
    .from("lead_merges")
    .insert({
      tenant_id: tenantId,
      canonical_id: canonicalId,
      absorbed_id: absorbedId,
      merged_by: mergedBy ?? null,
      source,
      repointed_counts: {},
      repointed_ids: {},
      field_patch: {},
    })
    .select("id")
    .single();

  if (mergeInitErr || !mergeRowInit) {
    throw new Error(`mergeLeads: failed to create lead_merges row: ${mergeInitErr?.message ?? "no data"}`);
  }

  const mergeId = (mergeRowInit as { id: string }).id;

  // ── 4. Move everything, saving the ids BEFORE each step so a half-finished merge can be put back ──
  const record: MergeRecord = {
    id: mergeId,
    tenant_id: tenantId,
    canonical_id: canonicalId,
    absorbed_id: absorbedId,
    field_patch: {},
    repointed_ids: {},
    synthesized_submission_id: null,
  };
  const repointedCounts: Record<string, number> = {};
  let synthesizedSubmissionId = "";

  const save = () =>
    run(
      supabase
        .from("lead_merges")
        .update({
          repointed_counts: repointedCounts,
          repointed_ids: record.repointed_ids,
          field_patch: record.field_patch,
          synthesized_submission_id: record.synthesized_submission_id,
        })
        .eq("id", mergeId),
      "saving the merge record",
    );
  const note = async (key: string, ids: string[]) => {
    record.repointed_ids[key] = ids;
    repointedCounts[key] = ids.length;
    await save();
  };
  const rowsOf = (name: string, leadId: string, columns = "") => leadRows(supabase, tableOf(name), tenantId, leadId, columns);
  const moveRows = async (name: string, skip: (row: Row) => boolean = () => false, columns = "") => {
    const t = tableOf(name);
    const ids = (await rowsOf(name, absorbedId, columns)).filter((r) => !skip(r)).map((r) => r[t.key ?? "id"] as string);
    if (!ids.length) return;
    await note(name, ids);
    await updateRows(supabase, t, tenantId, ids, { [t.column ?? "lead_id"]: canonicalId });
  };
  /** Skips rows the database allows only once per lead and the kept lead already has. */
  const moveUnlessKeptHas = async (name: string, columns: string, keyOf: (row: Row) => string | null) => {
    const kept = new Set((await rowsOf(name, canonicalId, columns)).map(keyOf).filter(Boolean));
    await moveRows(name, (r) => kept.has(keyOf(r)), columns);
  };

  try {
    // ── 3. A submission row keeps the absorbed lead's exact values ──
    synthesizedSubmissionId = await recordSubmission(supabase, {
      tenantId,
      leadId: canonicalId,
      formConfigId: absorbed.form_config_id ?? null,
      sessionId: absorbed.session_id ?? null,
      createdVia: source === "backfill" ? "backfill" : "manual",
      firstName: absorbed.first_name,
      lastName: absorbed.last_name,
      email: absorbed.email,
      phone: absorbed.phone,
      city: absorbed.city,
      country: absorbed.country,
      normalizedEmail: absorbed.normalized_email ?? null,
      customFields: absorbed.custom_fields as Record<string, unknown>,
      fileUrls: absorbed.file_urls as Record<string, unknown>,
      intakeSource: absorbed.intake_source,
      intakeMedium: absorbed.intake_medium,
      intakeCampaign: absorbed.intake_campaign,
      entityId: absorbed.entity_id,
      rawPayload: absorbed as unknown as Record<string, unknown>,
      matchedExisting: true,
      createdAt: absorbed.created_at,
    });
    record.synthesized_submission_id = synthesizedSubmissionId;
    await save();

    await moveRows("lead_submissions", (r) => r.id === synthesizedSubmissionId);
    for (const name of [
      "lead_notes", "lead_checklists", "lead_activities", "tasks", "email_threads", "conversations", "audit_logs", "events",
      "applications", "applicant_documents", "applicant_document_chunks", "applicant_document_extractions",
      "lead_test_scores", "lead_work_experience", "lead_references", "lead_assignment_history", "lead_move_log",
      "email_suppressions", "email_unsubscribe_tokens", "automation_email_log", "sms_suppressions", "sms_optout_tokens",
      "ai_drafts",
    ]) {
      await moveRows(name);
    }

    // One per lead and message batch / class / offering / channel: the kept lead's stays, the other stays behind.
    const activeKey = (cols: string[]) => (r: Row) =>
      r.deleted_at || cols.some((c) => !r[c]) ? null : cols.map((c) => r[c]).join(":");
    await moveUnlessKeptHas("email_messages", "source_id", (r) => (r.source_id as string) ?? null);
    await moveUnlessKeptHas("sms_messages", "blast_id", (r) => (r.blast_id as string) ?? null);
    await moveUnlessKeptHas("class_enrollments", "class_id, enrollment_type, deleted_at", activeKey(["class_id", "enrollment_type"]));
    await moveUnlessKeptHas("investor_commitments", "offering_id, deleted_at", activeKey(["offering_id"]));
    await moveUnlessKeptHas("lead_auto_enroll_optouts", "channel", (r) => r.channel as string);

    // Branches: only missing ones, and never a second origin.
    const keptBranches = await rowsOf("lead_branches", canonicalId, "branch_id, is_origin");
    const hasBranch = new Set(keptBranches.map((r) => r.branch_id));
    if (keptBranches.some((r) => r.is_origin)) {
      const second = (await rowsOf("lead_branches", absorbedId, "branch_id, is_origin"))
        .filter((r) => r.is_origin && !hasBranch.has(r.branch_id))
        .map((r) => r.id as string);
      if (second.length) {
        await note("lead_branches_origin_cleared", second);
        await updateRows(supabase, tableOf("lead_branches"), tenantId, second, { is_origin: false });
      }
    }
    await moveRows("lead_branches", (r) => hasBranch.has(r.branch_id), "branch_id");

    // Consents: every one moves, but only one unsigned link may stay live. The further lead's wins.
    const unsigned = (r: Row) => !r.deleted_at && r.status !== "signed";
    const keptUnsigned = (await rowsOf("lead_consents", canonicalId, "status, deleted_at")).filter(unsigned);
    const otherUnsigned = (await rowsOf("lead_consents", absorbedId, "status, deleted_at")).filter(unsigned);
    if (keptUnsigned.length && otherUnsigned.length) {
      const cancel = (otherIsFurther ? keptUnsigned : otherUnsigned).map((r) => r.id as string);
      await note("lead_consents_cancelled", cancel);
      await updateRows(supabase, tableOf("lead_consents"), tenantId, cancel, { deleted_at: new Date().toISOString() });
    }
    await moveRows("lead_consents");

    // ── lead_insights: one per lead, regenerable, so the absorbed one is dropped after success ──
    const keptHasInsight = (await rowsOf("lead_insights", canonicalId)).length > 0;
    if (!keptHasInsight) await moveRows("lead_insights");

    // Collaborators are copied (the count on the lead only follows inserts and deletes), and whoever
    // does not stay as assignee becomes one.
    const keptPeople = await rowsOf("lead_collaborators", canonicalId, "user_id");
    const known = new Set(keptPeople.map((r) => r.user_id));
    const finalAssignee = "assigned_to" in patch ? patch.assigned_to : canonical.assigned_to;
    const otherPeople = await rowsOf("lead_collaborators", absorbedId, "tenant_id, user_id");
    const replaced = [canonical.assigned_to, absorbed.assigned_to].filter((id) => id && id !== finalAssignee);
    const toAdd = new Set([...otherPeople.map((r) => r.user_id as string), ...(replaced as string[])]);
    const newRows = [...toAdd].filter((id) => !known.has(id)).map((user_id) => ({ tenant_id: tenantId, lead_id: canonicalId, user_id }));
    if (newRows.length) await run(supabase.from("lead_collaborators").insert(newRows), "adding collaborators");
    const noteAddedPeople = async () => {
      const added = (await rowsOf("lead_collaborators", canonicalId)).map((r) => r.id as string);
      await note("lead_collaborators_added", added.filter((id) => !keptPeople.some((k) => k.id === id)));
    };
    await noteAddedPeople();

    // ── Message plans: one active per channel. The further lead's carries on, the other is stopped ──
    const activePlan = (r: Row) => r.status === "active" || r.status === "paused";
    const keptPlans = (await rowsOf("sequence_enrollments", canonicalId, "channel, status")).filter(activePlan);
    const otherPlans = (await rowsOf("sequence_enrollments", absorbedId, "channel, status")).filter(activePlan);
    const [winning, losing] = otherIsFurther ? [otherPlans, keptPlans] : [keptPlans, otherPlans];
    const stop = losing.filter((p) => winning.some((w) => w.channel === p.channel)).map((p) => p.id as string);
    if (stop.length) {
      // Not put back by rollback or undo: a stopped plan must not start sending again on its own.
      await run(
        supabase.from("sequence_enrollments").update({ status: "unenrolled" }).eq("tenant_id", tenantId).in("id", stop),
        "stopping the second message plan",
      );
      await run(
        supabase.from("sequence_step_drafts").update({ status: "skipped" }).eq("tenant_id", tenantId).in("enrollment_id", stop).eq("status", "pending"),
        "skipping its pending messages",
      );
    }

    const waiting = (r: Row) => r.status === "waiting";
    const keptQueue = (await rowsOf("sequence_enrollment_queue", canonicalId, "channel, status")).filter(waiting);
    const otherQueue = (await rowsOf("sequence_enrollment_queue", absorbedId, "channel, status")).filter(waiting);
    const [winningQ, losingQ] = otherIsFurther ? [otherQueue, keptQueue] : [keptQueue, otherQueue];
    const cancelQ = losingQ.filter((p) => winningQ.some((w) => w.channel === p.channel)).map((p) => p.id as string);
    if (cancelQ.length) {
      await updateRows(supabase, tableOf("sequence_enrollment_queue"), tenantId, cancelQ, {
        status: "cancelled",
        reason: "The lead was merged with a duplicate.",
      });
    }

    await moveRows("sequence_enrollments");
    await moveRows("sequence_enrollment_queue");
    await moveRows("sequence_step_drafts");

    // ── 5. The lead itself. Email goes last: two live leads cannot share one. ──
    const { email, ...fields } = patch;
    const { email: emailChange, ...fieldChanges } = fieldPatch;
    record.field_patch = fieldChanges;
    await save();
    if (Object.keys(fields).length > 0) {
      await run(supabase.from("leads").update(fields).eq("id", canonicalId).eq("tenant_id", tenantId), "updating the kept lead");
      if ("assigned_to" in fields) await noteAddedPeople(); // the database adds the new assignee
    }

    // ── 6. Only now hide the absorbed lead ──
    await run(
      supabase.from("leads").update({ deleted_at: new Date().toISOString(), merged_into: canonicalId }).eq("id", absorbedId).eq("tenant_id", tenantId),
      "hiding the merged lead",
    );
    if (emailChange) {
      record.field_patch = fieldPatch;
      await save();
      await run(supabase.from("leads").update({ email }).eq("id", canonicalId).eq("tenant_id", tenantId), "updating the email");
    }

    // Regenerable leftovers, dropped only once nothing else can fail.
    if (keptHasInsight) {
      const dropped = (await rowsOf("lead_insights", absorbedId)).map((r) => r.id as string);
      if (dropped.length) {
        await note("lead_insights_deleted", dropped);
        await run(supabase.from("lead_insights").delete().eq("tenant_id", tenantId).in("id", dropped), "removing the second AI insight");
      }
    }
    const suggestions = await run<Row[]>(
      supabase.from("lead_duplicate_suggestions").delete().or(`lead_id.eq.${absorbedId},suggested_lead_id.eq.${absorbedId}`).select("id"),
      "removing duplicate suggestions",
    );
    repointedCounts.lead_duplicate_suggestions_deleted = suggestions?.length ?? 0;

    // ── 7. Finalize the merge record ──
    await save();
  } catch (err) {
    try {
      await restore(supabase, record);
      await run(supabase.from("lead_merges").update({ undone_at: new Date().toISOString() }).eq("id", mergeId), "closing the failed merge");
    } catch (restoreErr) {
      logger.error({ err: restoreErr, mergeId, tenantId }, "lead merge failed AND could not be put back");
    }
    throw err;
  }

  // ── 8. Emit submission audit for absorbed lead's data (shows on canonical's timeline) ──
  const formName = await resolveFormName(supabase, absorbed.form_config_id ?? null);
  await emitSubmissionAudit(supabase, {
    tenantId,
    leadId: canonicalId,
    submissionId: synthesizedSubmissionId,
    isFirst: false,
    matchedExisting: true,
    formName,
    requestId,
    createdAt: absorbed.created_at,
  });
  // Forward-only: canonical's last_activity_at advances only if absorbed's date is newer.
  await touchLastActivity(supabase, { leadId: canonicalId, tenantId, at: absorbed.created_at });

  // ── 9. Audit + event + notification ────────────────────────────────────
  await Promise.all([
    createAuditLog({
      tenantId,
      userId: mergedBy ?? undefined,
      action: "lead.merged",
      entityType: "lead",
      entityId: canonicalId,
      changes: {
        absorbed_id: { old: absorbedId, new: null },
        merge_id: { old: null, new: mergeId },
        source: { old: null, new: source },
      },
      requestId,
    }),
    emitEvent({
      tenantId,
      type: "lead.merged",
      entityType: "lead",
      entityId: canonicalId,
      payload: {
        absorbed_id: absorbedId,
        merge_id: mergeId,
        source,
        repointed_counts: repointedCounts,
      },
      requestId,
    }),
    (async () => {
      try {
        const refreshed = await loadLead(supabase, canonicalId);
        const canonicalWithPatch = refreshed ?? canonical;
        const leadName =
          `${canonicalWithPatch.first_name ?? ""} ${canonicalWithPatch.last_name ?? ""}`.trim() || "A lead";

        if (canonicalWithPatch.assigned_to) {
          await upsertThreadNotification({
            tenantId,
            userId: canonicalWithPatch.assigned_to,
            type: NotificationTypes.LEAD_CREATED,
            title: "Lead merged",
            message: `${leadName} — duplicate record absorbed`,
            link: `/leads/${canonicalId}`,
          });
        } else {
          const adminIds = await getTenantAdminRecipients(supabase, tenantId);
          await Promise.all(
            adminIds.map((adminId) =>
              upsertThreadNotification({
                tenantId,
                userId: adminId,
                type: NotificationTypes.LEAD_CREATED,
                title: "Lead merged",
                message: `${leadName} — duplicate record absorbed`,
                link: `/leads/${canonicalId}`,
              })
            )
          );
        }
      } catch {
        // non-fatal
      }
    })(),
  ]);

  return { canonicalId, mergeId, repointedCounts };
}

// ── undoMerge ──────────────────────────────────────────────────────────────

export interface UndoMergeResult {
  restoredAbsorbedId: string;
  canonicalId: string;
}

export async function undoMerge(
  supabase: SupabaseServiceClient,
  mergeId: string,
  tenantId: string,              // required — mismatch treated as not-found
  undoneBy?: string | null,
  requestId?: string
): Promise<UndoMergeResult> {
  const m = await run<(MergeRecord & { undone_at: string | null }) | null>(
    supabase.from("lead_merges").select("*").eq("id", mergeId).maybeSingle(),
    "reading the merge record",
  );

  // Treat tenant mismatch as not-found to avoid leaking existence across tenants
  if (!m || m.tenant_id !== tenantId) {
    throw new Error(`undoMerge: merge record ${mergeId} not found`);
  }
  if (m.undone_at !== null) {
    throw new Error(`undoMerge: merge ${mergeId} has already been undone`);
  }

  const { canonical_id: canonicalId, absorbed_id: absorbedId } = m;
  await restore(supabase, m);
  await run(supabase.from("lead_merges").update({ undone_at: new Date().toISOString() }).eq("id", mergeId), "marking the merge undone");

  // ── 6. Audit + event ───────────────────────────────────────────────────
  await Promise.all([
    createAuditLog({
      tenantId,
      userId: undoneBy ?? undefined,
      action: "lead.merge_undone",
      entityType: "lead",
      entityId: canonicalId,
      changes: {
        merge_id: { old: mergeId, new: null },
        restored_absorbed_id: { old: null, new: absorbedId },
      },
      requestId,
    }),
    emitEvent({
      tenantId,
      type: "lead.merge_undone",
      entityType: "lead",
      entityId: canonicalId,
      payload: { merge_id: mergeId, restored_absorbed_id: absorbedId },
      requestId,
    }),
  ]);

  return { restoredAbsorbedId: absorbedId, canonicalId };
}
