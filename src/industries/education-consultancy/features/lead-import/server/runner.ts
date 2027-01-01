// Adds (and removes, for Undo) the people of an import. Same shape as bulk-enroll-runner.ts: rows are saved at upload, an
// in-process timer plus an after() from the route work through them in short passes, one pass per import at a time.
//   - restart-safe: a row's id IS its lead's id, so a second insert cannot add anyone twice; every follow-up write is
//     keyed by that id too and can be repeated
//   - silent: no notification, email, automation, webhook or smart assignment. Do not add one here.
//   - a database that cannot be reached stops the pass and it is tried again; only a refused row is marked failed
import { logger } from "@/lib/logger";
import { createServiceClient } from "@/lib/supabase/server";
import { scopedClientForTenant, type ScopedClient } from "@/lib/supabase/scoped";
import { assignDisplayIds } from "@/lib/leads/assign-display-ids";
import { canonicalizeDestinationsForTenant } from "@/lib/leads/destination-catalog";
import { normalizeEmail, normalizePhone } from "@/lib/leads/dedup";
import { INDUSTRIES } from "@/industries/_registry";
import { buildLead } from "./build-lead";
import type { ImportChoices } from "./choices";
import type { ImportValues } from "../lib/fields";

const GROUP = 100;
const PASS_BUDGET_MS = 25_000;
const CLEAN_EVERY_MS = 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
const PAGE = 1000;

const g = globalThis as unknown as { __edgexLeadImportActive?: Set<string>; __edgexLeadImportScanning?: boolean; __edgexLeadImportCleanedAt?: number };

interface Import {
  id: string;
  kind: "lead" | "contact";
  status: string;
  choices: ImportChoices & { undo_by?: string };
  created_by: string | null;
  file_name: string;
}

interface Row {
  id: string;
  mapped: ImportValues;
  lead_stamp: string | null;
}

type DbError = { code?: string; message: string } | null;

/** Worth another try: no answer at all, or a database code that passes by itself (connection, overload, timeout, lock). */
class Unreachable extends Error {}
const TEMPORARY = /^(08|53|57)|^(40001|40P01|55P03)$|^PGRST00[0-3]$/;
const temporary = (error: DbError) => !!error && (!error.code || TEMPORARY.test(error.code));
/** For writes whose refusal the caller handles itself. */
function check<T extends { error: DbError }>(result: T): T {
  if (temporary(result.error)) throw new Unreachable(result.error!.message);
  return result;
}
/** For everything else: a refusal that will not go away ends the import instead of being retried for ever. */
function must<T extends { error: DbError }>(result: T): T {
  check(result);
  if (result.error) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result;
}

export async function processLeadImport(tenantId: string, importId: string, budgetMs: number = PASS_BUDGET_MS): Promise<void> {
  const active = (g.__edgexLeadImportActive ??= new Set<string>());
  if (active.has(importId)) return;
  active.add(importId);
  try {
    const db = await scopedClientForTenant(tenantId);
    const { data } = must(await db.from("lead_imports").select("id, kind, status, choices, created_by, file_name").eq("id", importId).maybeSingle());
    const run = data as unknown as Import | null;
    if (!run) return;
    const deadline = Date.now() + budgetMs;

    if (run.status === "queued") {
      if (!(await begin(db, tenantId, run))) return;
      run.status = "running";
    }
    const step = run.status === "running" ? addGroup : run.status === "undoing" ? removeGroup : null;
    while (step && Date.now() < deadline) {
      const more = await step(db, tenantId, run);
      await refreshCounts(db, run.id);
      if (!more) {
        must(
          await db
            .from("lead_imports")
            .update(run.status === "running" ? { status: "completed", finished_at: new Date().toISOString() } : { status: "undone" })
            .eq("id", run.id)
            .eq("status", run.status),
        );
        return;
      }
    }
  } catch (err) {
    if (err instanceof Unreachable) logger.warn({ err, importId }, "lead-import: database not answering, will try again");
    else {
      logger.error({ err, importId }, "lead-import: stopped");
      await stop(tenantId, importId);
    }
  } finally {
    active.delete(importId);
  }
}

/** Ends an import or an Undo that cannot go on, so the page is not stuck and Undo can be used (again). */
async function stop(tenantId: string, importId: string): Promise<void> {
  const db = await scopedClientForTenant(tenantId);
  const { data } = await db.from("lead_imports").select("status").eq("id", importId).maybeSingle();
  const status = (data as unknown as { status: string } | null)?.status;
  const now = new Date().toISOString();
  const end = (values: Record<string, unknown>) => db.from("lead_imports").update(values).eq("id", importId).eq("status", status!);
  if (status === "undoing") {
    await end({ status: "completed", error: "Undo stopped because of an error. The rest are still here; you can try again." });
  } else if (status === "queued" || status === "running") {
    try {
      // The group being worked on may be in already: record it, so Undo can take those people out again.
      const rows = await nextRows(db, importId, "pending");
      const { data: there } = await db.from("leads").select("id, updated_at").in("id", rows.map((r) => r.id));
      for (const l of (there ?? []) as unknown as { id: string; updated_at: string }[]) {
        await db.from("lead_import_rows").update({ outcome: "added", lead_stamp: l.updated_at }).eq("id", l.id).eq("outcome", "pending");
      }
      await refreshCounts(db, importId);
    } catch (err) {
      logger.error({ err, importId }, "lead-import: could not count what was added before stopping");
    }
    await end({ status: "failed", error: "The import stopped because of an error. The people already added are kept.", finished_at: now });
  }
}

/** The full check once more (people may have been added since), then close every row that is not going to be imported. */
async function begin(db: ScopedClient, tenantId: string, run: Import): Promise<boolean> {
  const { error } = check(await db.raw().rpc("check_lead_import", { p_tenant: tenantId, p_import: run.id }));
  if (error) {
    logger.error({ err: error, importId: run.id }, "lead-import: the check failed at start");
    must(await db.from("lead_imports").update({ status: "failed", error: "The people could not be checked.", finished_at: new Date().toISOString() }).eq("id", run.id));
    return false;
  }
  const skip = (reason: string, result: string) =>
    db
      .from("lead_import_rows")
      .update({ outcome: "skipped", reason, processed_at: new Date().toISOString() })
      .eq("import_id", run.id)
      .eq("outcome", "pending")
      .eq("check_result", result);
  must(await skip("Already in EdgeX", "have"));
  must(await skip("Twice in the file", "twice"));
  must(await skip("Mistake", "bad"));
  must(await skip("Maybe the same person", "maybe").eq("include", false));
  must(await db.from("lead_imports").update({ status: "running", started_at: new Date().toISOString() }).eq("id", run.id).eq("status", "queued"));
  return true;
}

async function nextRows(db: ScopedClient, importId: string, outcome: "pending" | "added"): Promise<Row[]> {
  const { data } = must(
    await db.from("lead_import_rows").select("id, mapped, lead_stamp").eq("import_id", importId).eq("outcome", outcome).order("row_number", { ascending: true }).limit(GROUP),
  );
  return (data ?? []) as unknown as Row[];
}

async function addGroup(db: ScopedClient, tenantId: string, run: Import): Promise<boolean> {
  const rows = await nextRows(db, run.id, "pending");
  if (!rows.length) return false;
  const mark = async (ids: string[], values: Record<string, unknown>) => {
    if (ids.length) must(await db.from("lead_import_rows").update({ processed_at: new Date().toISOString(), ...values }).in("id", ids).eq("outcome", "pending"));
  };

  // Already inserted by a pass that stopped before it could mark them.
  const { data: there } = must(await db.from("leads").select("id").in("id", rows.map((r) => r.id)));
  const inserted = new Set(((there ?? []) as unknown as { id: string }[]).map((l) => l.id));

  let todo = rows.filter((r) => !inserted.has(r.id));
  if (todo.length) {
    const { data } = must(await db.raw().rpc("lead_import_matches", { p_tenant: tenantId, p_import: run.id, p_rows: todo.map((r) => r.id) }));
    const matches = (data ?? []) as { row_id: string; lead_id: string }[];
    for (const m of matches) await mark([m.row_id], { outcome: "skipped", reason: "Already in EdgeX", matched_lead_id: m.lead_id });
    const matched = new Set(matches.map((m) => m.row_id));
    todo = todo.filter((r) => !matched.has(r.id));
  }

  const leads = [];
  for (const row of todo) {
    const destinations = row.mapped.destination ? await canonicalizeDestinationsForTenant(db.raw(), tenantId, [row.mapped.destination]) : [];
    leads.push(buildLead(run, row.id, row.mapped, destinations));
  }
  if (leads.length) {
    const group = check(await db.from("leads").insert(leads));
    if (!group.error) leads.forEach((l) => inserted.add(l.id));
    else {
      // One bad row must not stop the others.
      for (const lead of leads) {
        const { error } = check(await db.from("leads").insert(lead));
        if (!error) inserted.add(lead.id);
        else if (error.code === "23505") {
          // The id can be the duplicate too (another process, or an insert whose answer was lost): then it IS added.
          const { data } = must(await db.from("leads").select("id").eq("id", lead.id).maybeSingle());
          if (data) inserted.add(lead.id);
          else await mark([lead.id], { outcome: "skipped", reason: "Already in EdgeX" });
        } else {
          logger.error({ err: error, importId: run.id, rowId: lead.id }, "lead-import: a row was refused");
          await mark([lead.id], { outcome: "failed", reason: "Could not be saved" });
        }
      }
    }
  }

  await finishLeads(db, tenantId, run, rows.filter((r) => inserted.has(r.id)), mark);
  return true;
}

/** Everything Add lead writes besides the lead itself. Each write is keyed by the lead's id, so it can be repeated. */
async function finishLeads(
  db: ScopedClient,
  tenantId: string,
  run: Import,
  rows: Row[],
  mark: (ids: string[], values: Record<string, unknown>) => Promise<void>,
): Promise<void> {
  if (!rows.length) return;
  const ids = rows.map((r) => r.id);
  const { choices } = run;
  const missing: string[] = [];
  const note = (what: string, { error }: { error: DbError }) => {
    if (error) {
      logger.error({ err: error, importId: run.id }, `lead-import: ${what} not saved`);
      missing.push(what);
    }
  };

  await assignDisplayIds({
    supabase: db.raw(),
    tenantId,
    industryId: INDUSTRIES.EDUCATION_CONSULTANCY,
    destinationListId: run.kind === "lead" ? choices.list_id : null,
    leadIds: ids,
  });

  if (choices.branch_id) {
    note(
      "branch",
      check(
        await db.from("lead_branches").upsert(
          ids.map((lead_id) => ({ lead_id, branch_id: choices.branch_id, assigned_to: choices.assigned_to, is_origin: true })),
          // DO NOTHING only, so a target without tenant_id cannot move a row between tenants (here and below).
          { onConflict: "lead_id,branch_id", ignoreDuplicates: true },
        ),
      ),
    );
  }

  note(
    "history entry",
    check(
      await db.from("lead_submissions").upsert(
        rows.map((r) => ({
          id: r.id,
          lead_id: r.id,
          created_via: "manual",
          first_name: r.mapped.first_name ?? null,
          last_name: r.mapped.last_name ?? null,
          email: r.mapped.email ?? null,
          phone: r.mapped.phone ?? null,
          city: r.mapped.city ?? null,
          country: r.mapped.country ?? null,
          normalized_email: normalizeEmail(r.mapped.email),
          normalized_phone: normalizePhone(r.mapped.phone),
          intake_source: choices.source,
          intake_medium: "import",
          raw_payload: { ...r.mapped, import_id: run.id },
          matched_existing: false,
        })),
        { onConflict: "id", ignoreDuplicates: true },
      ),
    ),
  );

  note(
    "timeline entry",
    check(
      await db.from("audit_logs").upsert(
        ids.map((id) => ({
          id,
          user_id: run.created_by,
          action: "lead.submission",
          entity_type: "lead",
          entity_id: id,
          changes: {
            submission_id: { old: null, new: id },
            is_first: { old: null, new: true },
            matched_existing: { old: null, new: false },
            form_name: { old: null, new: null },
            created_via: { old: null, new: "manual" },
          },
        })),
        { onConflict: "id", ignoreDuplicates: true },
      ),
    ),
  );

  const notes = rows.filter((r) => r.mapped.notes);
  if (notes.length && run.created_by) {
    const { data } = await db.raw().auth.admin.getUserById(run.created_by);
    // lead_notes has no tenant_id; the leads it hangs on are this tenant's.
    note(
      "note",
      check(
        await db.raw().from("lead_notes").upsert(
          notes.map((r) => ({ id: r.id, lead_id: r.id, user_id: run.created_by, user_email: data?.user?.email ?? "unknown", content: r.mapped.notes })),
          { onConflict: "id", ignoreDuplicates: true },
        ),
      ),
    );
  }

  const { data } = must(await db.from("leads").select("id, updated_at, display_id").in("id", ids));
  if (choices.numbered && (data as unknown as { display_id: string | null }[]).some((l) => !l.display_id)) missing.push("lead number");
  const byStamp = new Map<string, string[]>();
  for (const l of (data ?? []) as unknown as { id: string; updated_at: string }[]) {
    byStamp.set(l.updated_at, [...(byStamp.get(l.updated_at) ?? []), l.id]);
  }
  const reason = missing.length ? `Added, but not saved: ${missing.join(", ")}` : null;
  for (const [lead_stamp, group] of byStamp) await mark(group, { outcome: "added", reason, lead_stamp });
}

// What makes a lead "worked on". Our own note and history entry carry the lead's id and do not count.
const WORK = [
  "tasks",
  "applications",
  "email_messages",
  "email_threads",
  "sms_messages",
  "conversations",
  "sequence_enrollments",
  "class_enrollments",
  "lead_activities",
] as const;

async function workedOn(db: ScopedClient, ids: string[]): Promise<Set<string>> {
  const found = new Set<string>();
  const look = async (table: string, ownId: boolean) => {
    let left = ids.filter((id) => !found.has(id));
    while (left.length) {
      const base = table === "lead_notes" ? db.raw().from(table).select("id, lead_id") : db.from(table).select(ownId ? "id, lead_id" : "lead_id");
      const { data } = must(await base.in("lead_id", left).limit(PAGE));
      const rows = (data ?? []) as unknown as { id?: string; lead_id: string }[];
      const before = found.size;
      for (const r of rows) if (!ownId || r.id !== r.lead_id) found.add(r.lead_id);
      // A full page may hide other leads: ask again without the ones already found. Unsure means the lead stays.
      if (rows.length < PAGE) return;
      if (found.size === before) return left.forEach((id) => found.add(id));
      left = left.filter((id) => !found.has(id));
    }
  };
  for (const table of WORK) await look(table, false);
  await look("lead_notes", true);
  await look("lead_submissions", true);
  return found;
}

async function removeGroup(db: ScopedClient, _tenantId: string, run: Import): Promise<boolean> {
  const rows = await nextRows(db, run.id, "added");
  if (!rows.length) return false;
  const ids = rows.map((r) => r.id);

  const { data } = must(await db.from("leads").select("id, updated_at, deleted_at").in("id", ids));
  const leads = new Map(((data ?? []) as unknown as { id: string; updated_at: string; deleted_at: string | null }[]).map((l) => [l.id, l]));
  const worked = await workedOn(db, ids);

  const remove: string[] = [];
  const gone: string[] = [];
  const keep: string[] = [];
  for (const row of rows) {
    const lead = leads.get(row.id);
    if (!lead || lead.deleted_at) gone.push(row.id);
    else if (worked.has(row.id) || !row.lead_stamp || lead.updated_at !== row.lead_stamp) keep.push(row.id);
    else remove.push(row.id);
  }

  if (remove.length) {
    must(await db.from("leads").update({ deleted_at: new Date().toISOString() }).in("id", remove).is("deleted_at", null));
    // The person who clicked Undo, on each lead's record. Best effort: the lead is already in the recycle bin.
    check(
      await db.from("audit_logs").insert(remove.map((id) => ({ user_id: run.choices.undo_by ?? null, action: "lead.deleted", entity_type: "lead", entity_id: id }))),
    );
  }
  const mark = async (group: string[], outcome: "removed" | "kept") => {
    if (group.length) must(await db.from("lead_import_rows").update({ outcome }).in("id", group).eq("outcome", "added"));
  };
  await mark([...remove, ...gone], "removed");
  await mark(keep, "kept");
  return true;
}

async function refreshCounts(db: ScopedClient, importId: string): Promise<void> {
  const count = async (outcomes: string[]) => {
    const { count } = must(await db.from("lead_import_rows").select("id", { count: "exact", head: true }).eq("import_id", importId).in("outcome", outcomes));
    return count ?? 0;
  };
  const [added, skipped, failed, removed, kept] = await Promise.all([
    count(["added", "removed", "kept"]),
    count(["skipped"]),
    count(["failed"]),
    count(["removed"]),
    count(["kept"]),
  ]);
  must(
    await db.from("lead_imports").update({ added_count: added, skipped_count: skipped, failed_count: failed, undone_count: removed, kept_count: kept }).eq("id", importId),
  );
}

/** Drafts never imported: gone after 7 days. Rows of finished imports: gone after 30, the counts stay. */
export async function cleanUpLeadImports(now: number = Date.now()): Promise<void> {
  const supabase = await createServiceClient();
  const before = (days: number) => new Date(now - days * DAY_MS).toISOString();

  const drafts = await supabase.from("lead_imports").delete().in("status", ["draft", "checking", "ready"]).lt("created_at", before(7));
  if (drafts.error) logger.error({ err: drafts.error }, "lead-import: failed to delete old drafts");

  const { data, error } = await supabase
    .from("lead_imports")
    .select("id")
    .in("status", ["completed", "failed", "undone"])
    .is("rows_deleted_at", null)
    .lt("finished_at", before(30))
    .limit(50);
  if (error) logger.error({ err: error }, "lead-import: failed to find old imports");
  for (const { id } of (data ?? []) as { id: string }[]) {
    const rows = await supabase.from("lead_import_rows").delete().eq("import_id", id);
    if (rows.error) logger.error({ err: rows.error, importId: id }, "lead-import: failed to delete old rows");
    else await supabase.from("lead_imports").update({ rows_deleted_at: new Date(now).toISOString() }).eq("id", id);
  }
}

export async function runLeadImportQueue(): Promise<void> {
  if (g.__edgexLeadImportScanning) return;
  g.__edgexLeadImportScanning = true;
  try {
    const supabase = await createServiceClient();
    const { data, error } = await supabase
      .from("lead_imports")
      .select("id, tenant_id")
      .in("status", ["queued", "running", "undoing"])
      .order("created_at", { ascending: true })
      .limit(20);
    if (error) throw new Error(`lead-import: failed to scan (${error.message})`);
    for (const run of (data ?? []) as { id: string; tenant_id: string }[]) {
      try {
        await processLeadImport(run.tenant_id, run.id);
      } catch (err) {
        logger.error({ err, importId: run.id }, "lead-import: pass threw");
      }
    }
    if (Date.now() - (g.__edgexLeadImportCleanedAt ?? 0) > CLEAN_EVERY_MS) {
      g.__edgexLeadImportCleanedAt = Date.now();
      await cleanUpLeadImports();
    }
  } finally {
    g.__edgexLeadImportScanning = false;
  }
}
