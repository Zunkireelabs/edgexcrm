import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

// A small in-memory stand-in for the database: enough of the query builder for the runner.
type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  tables: {} as Record<string, Record<string, unknown>[]>,
  written: new Set<string>(),
  insertError: null as null | ((rows: Record<string, unknown>[]) => { code?: string; message: string } | null),
  matches: [] as { row_id: string; lead_id: string }[],
  displayIds: [] as string[][],
  noNumbers: false,
  updateError: null as null | ((table: string, values: Record<string, unknown>) => { code?: string; message: string } | null),
}));

const STAMP = "2027-01-01T00:00:00Z";

function query(table: string) {
  const rows = () => (h.tables[table] ??= []);
  const filters: ((r: Row) => boolean)[] = [];
  let op: "select" | "update" | "delete" = "select";
  let values: Row = {};
  let limit = Infinity;
  let head = false;
  const run = () => {
    const refused = op === "update" ? h.updateError?.(table, values) : null;
    if (refused) return { data: null, error: refused };
    const hit = rows().filter((r) => filters.every((f) => f(r)));
    if (op === "update") {
      h.written.add(table);
      hit.forEach((r) => Object.assign(r, values));
    }
    if (op === "delete") h.tables[table] = rows().filter((r) => !hit.includes(r));
    return head ? { data: null, count: hit.length, error: null } : { data: hit.slice(0, limit).map((r) => ({ ...r })), error: null };
  };
  const q: Record<string, unknown> = {
    select: (_c?: string, options?: { head?: boolean }) => ((head = !!options?.head), q),
    update: (v: Row) => ((op = "update"), (values = v), q),
    delete: () => ((op = "delete"), q),
    eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), q),
    in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), q),
    is: (c: string, v: unknown) => (filters.push((r) => (r[c] ?? null) === v), q),
    lt: (c: string, v: string) => (filters.push((r) => String(r[c]) < v), q),
    order: () => q,
    limit: (n: number) => ((limit = n), q),
    maybeSingle: async () => ({ data: run().data?.[0] ?? null, error: null }),
    then: (ok: (v: unknown) => unknown) => Promise.resolve(run()).then(ok),
    insert: async (input: Row | Row[]) => {
      const list = Array.isArray(input) ? input : [input];
      const error = table === "leads" ? (h.insertError?.(list) ?? null) : null;
      if (error?.message === "answer lost") rows().push(...list.map((r) => ({ updated_at: STAMP, deleted_at: null, ...r })));
      if (!error) {
        h.written.add(table);
        rows().push(...list.map((r) => ({ updated_at: STAMP, deleted_at: null, ...r })));
      }
      return { error };
    },
    upsert: async (input: Row | Row[]) => {
      h.written.add(table);
      for (const r of Array.isArray(input) ? input : [input]) {
        if (!rows().some((x) => (x.id ?? x.lead_id) === (r.id ?? r.lead_id))) rows().push({ ...r });
      }
      return { error: null };
    },
  };
  return q;
}

const raw = {
  from: query,
  rpc: async (name: string) => ({ data: name === "lead_import_matches" ? h.matches : {}, error: null }),
  auth: { admin: { getUserById: async () => ({ data: { user: { email: "admin@example.com" } } }) } },
};
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: async () => raw }));
vi.mock("@/lib/supabase/scoped", () => ({ scopedClientForTenant: async () => ({ from: query, raw: () => raw }) }));
vi.mock("@/lib/leads/assign-display-ids", () => ({
  assignDisplayIds: async (o: { leadIds: string[] }) => {
    h.displayIds.push(o.leadIds);
    if (!h.noNumbers) (h.tables.leads ?? []).forEach((l) => o.leadIds.includes(l.id as string) && (l.display_id = "ADM-1"));
  },
}));
vi.mock("@/lib/leads/destination-catalog", () => ({ canonicalizeDestinationsForTenant: async (_s: unknown, _t: string, v: string[]) => v }));

import { cleanUpLeadImports, processLeadImport } from "./runner";

const choices = { list_id: "list-1", pipeline_id: "p", stage_id: "s", status: "new", branch_id: "b", assigned_to: null, source: "trade_show", numbered: true };
const person = (id: string, extra: Row = {}): Row => ({
  id, import_id: "imp", row_number: 2, outcome: "pending", check_result: "new", include: false, mapped: { first_name: id }, ...extra,
});
const rowsBy = (key: string) => Object.fromEntries(h.tables.lead_import_rows.map((r) => [r.id, r[key]]));
const imp = () => h.tables.lead_imports[0];
const run = () => processLeadImport("tenant-1", "imp");

beforeEach(() => {
  h.tables = { lead_imports: [{ id: "imp", kind: "lead", status: "running", choices, created_by: "user-1", file_name: "a.csv" }], lead_import_rows: [], leads: [] };
  h.written = new Set();
  h.insertError = null;
  h.matches = [];
  h.displayIds = [];
  h.noNumbers = false;
  h.updateError = null;
});

describe("importing", () => {
  it("adds people as complete as Add lead does, and writes nothing else", async () => {
    h.tables.lead_import_rows = [person("a", { mapped: { first_name: "Asha", notes: "met at a fair" } }), person("b")];
    await run();
    expect(h.tables.leads[0]).toMatchObject({ id: "a", is_final: true, list_id: "list-1", stage_id: "s", branch_id: "b", tags: ["student"], intake_source: "trade_show", custom_fields: { import_batch: "imp" } });
    expect(rowsBy("outcome")).toEqual({ a: "added", b: "added" });
    expect(rowsBy("lead_stamp")).toEqual({ a: STAMP, b: STAMP });
    expect(imp()).toMatchObject({ status: "completed", added_count: 2 });
    expect(h.tables.lead_notes).toMatchObject([{ id: "a", lead_id: "a", content: "met at a fair" }]);
    expect(h.displayIds).toEqual([["a", "b"]]);
    // Silent: no notification, message, task or event is written.
    expect([...h.written].sort()).toEqual(["audit_logs", "lead_branches", "lead_import_rows", "lead_imports", "lead_notes", "lead_submissions", "leads"]);
  });

  it("adds a contact with the tag 'other' and no stage", async () => {
    imp().kind = "contact";
    h.tables.lead_import_rows = [person("a")];
    await run();
    expect(h.tables.leads[0]).toMatchObject({ tags: ["other"], list_id: null });
  });

  it("adds nobody twice after a restart", async () => {
    h.tables.lead_import_rows = [person("a"), person("b")];
    h.tables.leads = [{ id: "a", updated_at: STAMP }]; // inserted, then the server stopped
    await run();
    expect(h.tables.leads.map((l) => l.id)).toEqual(["a", "b"]);
    expect(rowsBy("outcome")).toEqual({ a: "added", b: "added" });
  });

  it("skips someone added by hand meanwhile", async () => {
    h.tables.lead_import_rows = [person("a"), person("b")];
    h.matches = [{ row_id: "a", lead_id: "old" }];
    await run();
    expect(h.tables.leads.map((l) => l.id)).toEqual(["b"]);
    expect(rowsBy("reason").a).toBe("Already in EdgeX");
  });

  it("retries a refused group one by one, so only the bad rows are left out", async () => {
    h.tables.lead_import_rows = [person("a"), person("bad"), person("dup")];
    h.insertError = (rows) =>
      rows.some((r) => r.id === "bad") ? { code: "22001", message: "too long" } : rows.some((r) => r.id === "dup") ? { code: "23505", message: "dup" } : null;
    await run();
    expect(rowsBy("outcome")).toEqual({ a: "added", bad: "failed", dup: "skipped" });
    expect(imp()).toMatchObject({ added_count: 1, failed_count: 1, skipped_count: 1 });
  });

  it("leaves the rows waiting when the database does not answer", async () => {
    h.tables.lead_import_rows = [person("a")];
    h.insertError = () => ({ message: "fetch failed" });
    await run();
    expect(rowsBy("outcome")).toEqual({ a: "pending" });
    expect(imp().status).toBe("running");
  });

  it("counts a duplicate id as added, not as already in EdgeX", async () => {
    h.tables.lead_import_rows = [person("a")];
    // The first insert worked but its answer was lost; the single retry then hits the same id.
    let calls = 0;
    h.insertError = () => (++calls === 1 ? { code: "23505", message: "answer lost" } : { code: "23505", message: "leads_pkey" });
    await run();
    expect(rowsBy("outcome")).toEqual({ a: "added" });
  });

  it("says when a lead did not get its number", async () => {
    h.tables.lead_import_rows = [person("a")];
    h.noNumbers = true;
    await run();
    expect(rowsBy("reason").a).toBe("Added, but not saved: lead number");
  });

  it("ends as failed on an error that will not go away, and keeps who was added", async () => {
    h.tables.lead_import_rows = [person("a"), person("b")];
    let broken = true;
    h.updateError = (table, values) => {
      if (table !== "lead_import_rows" || values.outcome !== "added" || !broken) return null;
      broken = false;
      return { code: "42703", message: "column does not exist" };
    };
    await run();
    expect(imp()).toMatchObject({ status: "failed", added_count: 2 });
    expect(rowsBy("outcome")).toEqual({ a: "added", b: "added" });
  });

  it("keeps trying on a timeout", async () => {
    h.tables.lead_import_rows = [person("a")];
    h.updateError = (table) => (table === "lead_import_rows" ? { code: "57014", message: "statement timeout" } : null);
    await run();
    expect(imp().status).toBe("running");
  });

  it("at start, closes every row that will not be imported; a ticked 'maybe' is imported", async () => {
    imp().status = "queued";
    h.tables.lead_import_rows = ["have", "twice", "bad", "maybe"].map((c) => person(c, { check_result: c }));
    h.tables.lead_import_rows.push(person("ticked", { check_result: "maybe", include: true }), person("new"));
    await run();
    expect(rowsBy("outcome")).toEqual({ have: "skipped", twice: "skipped", bad: "skipped", maybe: "skipped", ticked: "added", new: "added" });
  });
});

describe("undo", () => {
  it("removes only the people nobody has worked on", async () => {
    imp().status = "undoing";
    const ids = ["untouched", "edited", "noted", "tasked", "resubmitted", "nostamp"];
    h.tables.lead_import_rows = ids.map((id) => person(id, { outcome: "added", lead_stamp: id === "nostamp" ? null : STAMP }));
    h.tables.leads = ids.map((id) => ({ id, updated_at: id === "edited" ? "2027-01-02T00:00:00Z" : STAMP, deleted_at: null }));
    // Our own note and history entry carry the lead's id.
    h.tables.lead_notes = [{ id: "untouched", lead_id: "untouched" }, { id: "n2", lead_id: "noted" }];
    h.tables.lead_submissions = [{ id: "untouched", lead_id: "untouched" }, { id: "s2", lead_id: "resubmitted" }];
    h.tables.tasks = [{ id: "t", lead_id: "tasked" }];
    await run();
    expect(h.tables.leads.filter((l) => l.deleted_at).map((l) => l.id)).toEqual(["untouched"]);
    expect(rowsBy("outcome")).toEqual({ untouched: "removed", edited: "kept", noted: "kept", tasked: "kept", resubmitted: "kept", nostamp: "kept" });
    expect(imp()).toMatchObject({ status: "undone", undone_count: 1, kept_count: 5, added_count: 6 });
  });
});

describe("undo that cannot go on", () => {
  it("ends, so it can be started again", async () => {
    imp().status = "undoing";
    h.tables.lead_import_rows = [person("a", { outcome: "added", lead_stamp: STAMP })];
    h.tables.leads = [{ id: "a", updated_at: STAMP, deleted_at: null }];
    h.updateError = (table) => (table === "leads" ? { code: "42501", message: "permission denied" } : null);
    await run();
    expect(imp()).toMatchObject({ status: "completed", error: expect.stringContaining("Undo stopped") });
    expect(rowsBy("outcome")).toEqual({ a: "added" });
  });
});

describe("clean-up", () => {
  it("deletes old drafts, and old rows but not their import", async () => {
    h.tables.lead_imports = [
      { id: "old-draft", status: "ready", created_at: "2026-12-01" },
      { id: "new-draft", status: "draft", created_at: "2026-12-31" },
      { id: "old-done", status: "completed", created_at: "2026-11-01", finished_at: "2026-11-01", rows_deleted_at: null },
    ];
    h.tables.lead_import_rows = [person("a", { import_id: "old-done" }), person("b", { import_id: "new-draft" })];
    await cleanUpLeadImports(Date.parse("2027-01-01T00:00:00Z"));
    expect(h.tables.lead_imports.map((i) => i.id)).toEqual(["new-draft", "old-done"]);
    expect(h.tables.lead_import_rows.map((r) => r.id)).toEqual(["b"]);
    expect(h.tables.lead_imports[1].rows_deleted_at).toBeTruthy();
  });
});

it("the runner imports nothing that sends or assigns", () => {
  const source = ["runner.ts", "build-lead.ts", "choices.ts"].map((f) => readFileSync(`${__dirname}/${f}`, "utf8")).join("\n");
  const modules = [...source.matchAll(/^import .* from "(.+)";$/gm)].map((m) => m[1]);
  expect(modules.join("\n")).not.toMatch(/notif|email|sms|autorespond|auto-enroll|smart-assign|webhook|api\/audit/i);
});
