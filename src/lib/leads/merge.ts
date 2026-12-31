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
import { buildMergePatch, isFurtherAlong, sameValue, type FunnelList, combineEnrollments, type Enrollment } from "./merge-rules";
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

/** Tables where the merge compares the two leads' rows, and the columns it compares. */
const RULE_COLUMNS: Record<string, string> = {
  email_messages: "source_id",
  sms_messages: "blast_id",
  // Attendance hangs on the enrollment, so it comes embedded in the same read.
  class_enrollments: "class_id, enrollment_type, deleted_at, fee_paid, fee_amount, notes, status, class_attendance(id, session_date)",
  investor_commitments: "offering_id, deleted_at",
  lead_auto_enroll_optouts: "channel",
  lead_branches: "branch_id, is_origin",
  lead_consents: "status, deleted_at",
  lead_collaborators: "user_id",
  sequence_enrollments: "channel, status",
  sequence_enrollment_queue: "channel, status",
};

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

/** Runs independent writes at once. Waits for every one to finish before reporting, so no late write lands after a rollback. */
async function settle(tasks: Promise<unknown>[]): Promise<void> {
  const failed = (await Promise.allSettled(tasks)).find((r) => r.status === "rejected");
  if (failed) throw failed.reason;
}

async function loadLead(supabase: SupabaseServiceClient, id: string): Promise<Lead | null> {
  return run<Lead | null>(supabase.from("leads").select("*").eq("id", id).maybeSingle(), "reading the lead");
}

/** Per kept enrollment id: the hidden lead's enrollment of the same class, and what was changed on the kept one. */
type EnrollmentPatches = Record<string, { from: string; changes: { old: Row; new: Row }[] }>;

/** What a merge did, as kept in lead_merges: enough to put all of it back. */
interface MergeRecord {
  id: string;
  tenant_id: string;
  canonical_id: string;
  absorbed_id: string;
  /** Lead columns as {old, new}, plus the key `class_enrollments` (EnrollmentPatches), which is not a lead column. */
  field_patch: Record<string, { old: unknown; new: unknown }>;
  repointed_ids: Record<string, string[]>;
  synthesized_submission_id: string | null;
}

/** Puts a whole or half-finished merge back. Old merge records only hold the older keys and undo as before. */
async function restore(supabase: SupabaseServiceClient, m: MergeRecord): Promise<void> {
  const { tenant_id: tenantId, canonical_id: canonicalId, absorbed_id: absorbedId } = m;
  const rids = m.repointed_ids ?? {};

  // Only rows still on the surviving lead: one relinked since the merge is someone's choice, and stays.
  // One failure must not leave the rest moved, so try them all and report at the end.
  const failed: unknown[] = [];
  const tryAll = async (tasks: PromiseLike<unknown>[]) => {
    for (const r of await Promise.allSettled(tasks)) if (r.status === "rejected") failed.push(r.reason);
  };
  await tryAll(
    LEAD_TABLES.filter((t) => rids[t.table]?.length).map((t) =>
      updateRows(supabase, t, tenantId, rids[t.table], { [t.column ?? "lead_id"]: absorbedId }, canonicalId),
    ),
  );
  // lead_insights_deleted and lead_duplicate_suggestions are regenerable and not restored.

  // These need the rows back where they were first.
  await tryAll([
    updateRows(supabase, tableOf("lead_branches"), tenantId, rids.lead_branches_origin_cleared ?? [], { is_origin: true }),
    updateRows(supabase, tableOf("lead_consents"), tenantId, rids.lead_consents_cancelled ?? [], { deleted_at: null }),
  ]);

  if (m.synthesized_submission_id) {
    await tryAll([
      run(supabase.from("lead_submissions").delete().eq("id", m.synthesized_submission_id), "removing the merge's submission"),
      // Also its timeline entry, or merging again leaves a stale duplicate.
      run(
        supabase
          .from("audit_logs")
          .delete()
          .eq("entity_id", canonicalId)
          .eq("action", "lead.submission")
          .filter("changes->submission_id->>new", "eq", m.synthesized_submission_id),
        "removing the merge's history entry",
      ),
    ]);
  }

  const { class_enrollments: enrollments, ...leadPatch } = (m.field_patch ?? {}) as MergeRecord["field_patch"] & {
    class_enrollments?: EnrollmentPatches;
  };
  if (enrollments) await tryAll([restoreEnrollments(supabase, tenantId, enrollments, rids.class_attendance ?? [])]);

  // Restore an old value only while the lead still holds what the merge set, so later edits survive.
  const current = (await loadLead(supabase, canonicalId)) as unknown as Row | null;
  const revert: Row = {};
  for (const [key, change] of Object.entries(leadPatch)) {
    if (current && sameValue(current[key], change.new)) revert[key] = change.old;
  }
  if (Object.keys(revert).length > 0) {
    await run(supabase.from("leads").update(revert).eq("id", canonicalId).eq("tenant_id", tenantId), "restoring the kept lead");
  }

  if (rids.lead_collaborators_added?.length) {
    let q = supabase.from("lead_collaborators").delete().in("id", rids.lead_collaborators_added).eq("tenant_id", tenantId);
    const assignee = ("assigned_to" in revert ? revert.assigned_to : current?.assigned_to) as string | null | undefined;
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

/** Gives the attendance back and puts the kept enrollment's values back, unless someone changed them since. */
async function restoreEnrollments(
  supabase: SupabaseServiceClient,
  tenantId: string,
  patches: EnrollmentPatches,
  attendanceIds: string[],
): Promise<void> {
  const current = await run<Row[]>(
    supabase.from("class_enrollments").select("id, fee_paid, fee_amount, notes, status").eq("tenant_id", tenantId).in("id", Object.keys(patches)),
    "reading the class enrollments",
  );
  await settle(
    Object.entries(patches).map(async ([keptId, { from, changes }]) => {
      if (attendanceIds.length) {
        await run(
          supabase.from("class_attendance").update({ enrollment_id: from }).eq("tenant_id", tenantId).eq("enrollment_id", keptId).in("id", attendanceIds),
          "giving back attendance",
        );
      }
      const row = current.find((r) => r.id === keptId);
      const unchanged = changes.filter((c) => row && Object.entries(c.new).every(([k, v]) => sameValue(row[k], v)));
      if (unchanged.length) {
        await run(
          supabase.from("class_enrollments").update(Object.assign({}, ...unchanged.map((c) => c.old))).eq("tenant_id", tenantId).eq("id", keptId),
          "restoring the class enrollment",
        );
      }
    }),
  );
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

  // ── 3. Everything the merge does is worked out first, then written, so it can be put back ──
  const record: MergeRecord = {
    id: mergeId,
    tenant_id: tenantId,
    canonical_id: canonicalId,
    absorbed_id: absorbedId,
    field_patch: fieldPatch,
    repointed_ids: {},
    synthesized_submission_id: null,
  };
  const repointedCounts: Record<string, number> = {};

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
  const note = (key: string, ids: string[]) => {
    record.repointed_ids[key] = ids;
    repointedCounts[key] = ids.length;
  };
  const move = (name: string) => {
    const t = tableOf(name);
    return updateRows(supabase, t, tenantId, record.repointed_ids[name] ?? [], { [t.column ?? "lead_id"]: canonicalId });
  };

  try {
    // Every table is read at once: the absorbed lead's rows, and the kept lead's where a rule compares them.
    const readAll = async (names: string[], leadId: string) => {
      const pages = await Promise.all(names.map((n) => leadRows(supabase, tableOf(n), tenantId, leadId, RULE_COLUMNS[n])));
      return Object.fromEntries(names.map((n, i) => [n, pages[i]])) as Record<string, Row[]>;
    };
    const [submitting, readingOther, readingKept] = [
      // A submission row keeps the absorbed lead's exact values. It sits on the kept lead, so it is never "moved".
      recordSubmission(supabase, {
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
      }).then((id) => (record.synthesized_submission_id = id)),
      readAll([...LEAD_TABLES.map((t) => t.table), "lead_collaborators"], absorbedId),
      readAll(Object.keys(RULE_COLUMNS).concat("lead_insights"), canonicalId),
    ] as const;
    // A failed read must not roll back while the submission is still being written: it would be left behind.
    await settle([submitting, readingOther, readingKept]);
    const [other, kept] = [await readingOther, await readingKept];

    const idsOf = (rows: Row[]) => rows.map((r) => r.id as string);
    // Which of the absorbed lead's rows stay behind because the database allows only one per lead.
    const activeKey = (cols: string[]) => (r: Row) =>
      r.deleted_at || cols.some((c) => !r[c]) ? null : cols.map((c) => r[c]).join(":");
    const onePerLead: Record<string, (r: Row) => unknown> = {
      email_messages: (r) => r.source_id,
      sms_messages: (r) => r.blast_id,
      class_enrollments: activeKey(["class_id", "enrollment_type"]),
      investor_commitments: activeKey(["offering_id"]),
      lead_auto_enroll_optouts: (r) => r.channel,
      lead_branches: (r) => r.branch_id, // only missing branches
      lead_insights: () => "one", // regenerable, so the absorbed one is dropped after success
    };
    for (const t of LEAD_TABLES) {
      const keyOf = onePerLead[t.table];
      const taken = new Set(keyOf ? kept[t.table].map(keyOf).filter(Boolean) : []);
      const ids = other[t.table].filter((r) => !keyOf || !taken.has(keyOf(r))).map((r) => r[t.key ?? "id"] as string);
      if (ids.length) note(t.table, ids);
    }

    // Branches: never a second origin.
    const secondOrigin = kept.lead_branches.some((r) => r.is_origin)
      ? idsOf(other.lead_branches.filter((r) => r.is_origin && record.repointed_ids.lead_branches?.includes(r.id as string)))
      : [];
    if (secondOrigin.length) note("lead_branches_origin_cleared", secondOrigin);

    // Consents: every one moves, but only one unsigned link may stay live. The further lead's wins.
    const unsigned = (r: Row) => !r.deleted_at && r.status !== "signed";
    const [keptUnsigned, otherUnsigned] = [kept.lead_consents.filter(unsigned), other.lead_consents.filter(unsigned)];
    const cancelConsents =
      keptUnsigned.length && otherUnsigned.length ? idsOf(otherIsFurther ? keptUnsigned : otherUnsigned) : [];
    if (cancelConsents.length) note("lead_consents_cancelled", cancelConsents);

    // Collaborators are copied (the count on the lead only follows inserts and deletes), and the assignee and
    // whoever stops being one are on the list. Ids are chosen here so they are saved before the insert.
    const known = new Set(kept.lead_collaborators.map((r) => r.user_id));
    const finalAssignee = "assigned_to" in patch ? patch.assigned_to : canonical.assigned_to;
    const toAdd = new Set(
      [...other.lead_collaborators.map((r) => r.user_id), canonical.assigned_to, absorbed.assigned_to, finalAssignee].filter(Boolean) as string[],
    );
    const newPeople = [...toAdd]
      .filter((id) => !known.has(id))
      .map((user_id) => ({ id: crypto.randomUUID(), tenant_id: tenantId, lead_id: canonicalId, user_id }));
    if (newPeople.length) note("lead_collaborators_added", newPeople.map((r) => r.id));

    // Message plans: one active per channel. The further lead's carries on, the other is stopped.
    const losers = (table: string, live: (r: Row) => boolean) => {
      const [mine, theirs] = [kept[table].filter(live), other[table].filter(live)];
      const [winning, losing] = otherIsFurther ? [theirs, mine] : [mine, theirs];
      return idsOf(losing.filter((p) => winning.some((w) => w.channel === p.channel)));
    };
    const stop = losers("sequence_enrollments", (r) => r.status === "active" || r.status === "paused");
    const cancelQueued = losers("sequence_enrollment_queue", (r) => r.status === "waiting");

    // Same class on both (the database allows one row per lead): the kept row takes over payment, notes and attendance.
    const sameClass = activeKey(["class_id", "enrollment_type"]);
    const enrollmentPatches: EnrollmentPatches = {};
    const enrollmentWrites: (() => Promise<unknown>)[] = [];
    const movedAttendance: string[] = [];
    for (const hidden of other.class_enrollments) {
      const mine = kept.class_enrollments.find((r) => sameClass(r) !== null && sameClass(r) === sameClass(hidden));
      if (!mine) continue;
      const changes = combineEnrollments(mine as unknown as Enrollment, hidden as unknown as Enrollment, otherIsFurther);
      const taken = new Set(((mine.class_attendance ?? []) as Row[]).map((a) => a.session_date));
      const ids = idsOf(((hidden.class_attendance ?? []) as Row[]).filter((a) => !taken.has(a.session_date)));
      if (!changes.length && !ids.length) continue;
      const keptId = mine.id as string;
      enrollmentPatches[keptId] = { from: hidden.id as string, changes };
      movedAttendance.push(...ids);
      if (changes.length) {
        enrollmentWrites.push(() =>
          run(
            supabase.from("class_enrollments").update(Object.assign({}, ...changes.map((c) => c.new))).eq("tenant_id", tenantId).eq("id", keptId),
            "updating the class enrollment",
          ),
        );
      }
      if (ids.length) {
        enrollmentWrites.push(() =>
          run(supabase.from("class_attendance").update({ enrollment_id: keptId }).eq("tenant_id", tenantId).in("id", ids), "moving attendance"),
        );
      }
    }
    if (movedAttendance.length) note("class_attendance", movedAttendance);
    if (Object.keys(enrollmentPatches).length) {
      record.field_patch = { ...fieldPatch, class_enrollments: enrollmentPatches as unknown as { old: unknown; new: unknown } };
    }

    // ── 4. Saved once, BEFORE the first move ──
    await save();

    const planTables = ["sequence_enrollments", "sequence_enrollment_queue", "sequence_step_drafts"];
    await settle([
      ...LEAD_TABLES.map((t) => t.table)
        .filter((n) => !planTables.includes(n) && n !== "lead_branches" && n !== "lead_consents")
        .map(move),
      updateRows(supabase, tableOf("lead_branches"), tenantId, secondOrigin, { is_origin: false }).then(() => move("lead_branches")),
      updateRows(supabase, tableOf("lead_consents"), tenantId, cancelConsents, { deleted_at: new Date().toISOString() })
        .then(() => move("lead_consents")),
      ...enrollmentWrites.map((write) => write()),
      newPeople.length ? run(supabase.from("lead_collaborators").insert(newPeople), "adding collaborators") : Promise.resolve(),
    ]);

    // Plans last: stopping one is not undone, so it happens only once the rest has moved.
    if (stop.length) {
      await run(
        supabase.from("sequence_enrollments").update({ status: "unenrolled" }).eq("tenant_id", tenantId).in("id", stop),
        "stopping the second message plan",
      );
      await run(
        supabase.from("sequence_step_drafts").update({ status: "skipped" }).eq("tenant_id", tenantId).in("enrollment_id", stop).eq("status", "pending"),
        "skipping its pending messages",
      );
    }
    await updateRows(supabase, tableOf("sequence_enrollment_queue"), tenantId, cancelQueued, {
      status: "cancelled",
      reason: "The lead was merged with a duplicate.",
    });
    await settle(planTables.map(move));

    // ── 5. The lead itself. Email goes last: two live leads cannot share one. ──
    const { email, ...fields } = patch;
    if (Object.keys(fields).length > 0) {
      await run(supabase.from("leads").update(fields).eq("id", canonicalId).eq("tenant_id", tenantId), "updating the kept lead");
    }

    // ── 6. Only now hide the absorbed lead ──
    await run(
      supabase.from("leads").update({ deleted_at: new Date().toISOString(), merged_into: canonicalId }).eq("id", absorbedId).eq("tenant_id", tenantId),
      "hiding the merged lead",
    );
    if ("email" in patch) {
      await run(supabase.from("leads").update({ email }).eq("id", canonicalId).eq("tenant_id", tenantId), "updating the email");
    }

    // Regenerable leftovers, dropped only once nothing else can fail.
    const droppedInsights = kept.lead_insights.length ? idsOf(other.lead_insights) : [];
    if (droppedInsights.length) note("lead_insights_deleted", droppedInsights);
    const [, suggestions] = await Promise.all([
      droppedInsights.length
        ? run(supabase.from("lead_insights").delete().eq("tenant_id", tenantId).in("id", droppedInsights), "removing the second AI insight")
        : null,
      run<Row[]>(
        supabase.from("lead_duplicate_suggestions").delete().or(`lead_id.eq.${absorbedId},suggested_lead_id.eq.${absorbedId}`).select("id"),
        "removing duplicate suggestions",
      ),
    ]);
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

  // ── 8. Submission audit (shows on the kept lead's timeline), merge audit and notification ──
  const formName = await resolveFormName(supabase, absorbed.form_config_id ?? null);
  await Promise.all([
    emitSubmissionAudit(supabase, {
      tenantId,
      leadId: canonicalId,
      submissionId: record.synthesized_submission_id,
      isFirst: false,
      matchedExisting: true,
      formName,
      requestId,
      createdAt: absorbed.created_at,
    }),
    // Forward-only: last_activity_at advances only if the absorbed lead's date is newer.
    touchLastActivity(supabase, { leadId: canonicalId, tenantId, at: absorbed.created_at }),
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
