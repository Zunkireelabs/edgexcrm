// EDGEX-323: a merge loses nothing. Runs against a small in-memory stand-in for the database; the real one is
// covered in merge-conversations.db.test.ts (CI).
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/api/audit", () => ({ createAuditLog: vi.fn(async () => {}), emitEvent: vi.fn(async () => {}) }));
vi.mock("@/lib/notifications", () => ({
  upsertThreadNotification: vi.fn(async () => {}),
  getTenantAdminRecipients: vi.fn(async () => []),
  NotificationTypes: { LEAD_CREATED: "lead.created" },
}));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

import { mergeLeads, undoMerge } from "./merge";
import { buildMergePatch, isFurtherAlong, suggestKept, type FunnelList } from "./merge-rules";
import type { Lead } from "@/types/database";

type Row = Record<string, unknown>;
let data: Record<string, Row[]>;
let failOn: { table: string; op: string } | null;
let slow: { table: string; op: string } | null;
let nextId = 0;

function from(table: string) {
  const filters: ((r: Row) => boolean)[] = [];
  let op = "select";
  let patch: Row = {};
  let inserted: Row[] = [];
  let range: [number, number] | null = null;
  let embed = false;
  const run = () => {
    if (failOn?.table === table && failOn.op === op) return { data: null, error: { message: "boom" } };
    const rows = (data[table] ??= []);
    if (op === "insert") {
      const added = inserted.map((r) => ({ id: `new-${++nextId}`, ...(table === "lead_merges" ? { undone_at: null } : {}), ...r }));
      rows.push(...added);
      return { data: added, error: null };
    }
    let hit = rows.filter((r) => filters.every((f) => f(r)));
    if (op === "update") hit.forEach((r) => Object.assign(r, patch));
    if (op === "delete") data[table] = rows.filter((r) => !hit.includes(r));
    if (range) hit = hit.slice(range[0], range[1] + 1);
    const withAttendance = (r: Row) => ({ ...r, class_attendance: (data.class_attendance ?? []).filter((a) => a.enrollment_id === r.id).map((a) => ({ ...a })) });
    return { data: hit.map((r) => (embed ? withAttendance(r) : { ...r })), error: null };
  };
  const q = {
    select: (cols?: string) => ((embed = !!cols?.includes("class_attendance(")), q),
    insert: (r: Row | Row[]) => ((op = "insert"), (inserted = [r].flat()), q),
    update: (p: Row) => ((op = "update"), (patch = p), q),
    delete: () => ((op = "delete"), q),
    eq: (c: string, v: unknown) => (filters.push((r) => r[c] === v), q),
    neq: (c: string, v: unknown) => (filters.push((r) => r[c] !== v), q),
    in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), q),
    lt: (c: string, v: string) => (filters.push((r) => String(r[c]) < v), q),
    or: (expr: string) => {
      const parts = expr.split(",").map((p) => p.split(".eq."));
      filters.push((r) => parts.some(([c, v]) => r[c] === v));
      return q;
    },
    filter: () => (filters.push(() => false), q),
    order: () => q,
    range: (a: number, b: number) => ((range = [a, b]), q),
    single: async () => {
      if (slow?.table === table && slow.op === op) await new Promise((done) => setTimeout(done, 20));
      const { data: d, error } = run();
      return { data: d?.[0] ?? null, error };
    },
    maybeSingle: async () => q.single(),
    // Every query takes a moment, so queries started together really overlap.
    then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) =>
      new Promise((done) => setTimeout(done, slow?.table === table && slow.op === op ? 20 : 0)).then(run).then(ok, no),
  };
  return q;
}
const db = { from } as unknown as Parameters<typeof mergeLeads>[0];

const LISTS = [
  { id: "pre", slug: "pre-qualified", sort_order: 1 },
  { id: "qual", slug: "qualified", sort_order: 2 },
  { id: "pros", slug: "prospects", sort_order: 3 },
  { id: "apps", slug: "applications", sort_order: 4 },
  { id: "arch", slug: "archived", sort_order: 9, is_archive: true },
  { id: "del", slug: "delete", sort_order: 10 },
  { id: "stag", slug: "migration-qc", sort_order: 11, is_staging: true },
];

const lead = (id: string, extra: Row = {}) => ({
  id, tenant_id: "t", deleted_at: null, converted_at: null, list_id: null, assigned_to: null, branch_id: null,
  custom_fields: {}, file_urls: {}, tags: [], destinations: [], email: null, pre_app_fee_status: null,
  created_at: "2026-01-01T00:00:00Z", last_activity_at: "2026-01-01T00:00:00Z", ...extra,
});

// The client's case: an almost empty old lead, and a newer one with all the work on it.
function seed() {
  data = {
    lead_lists: LISTS.map((l) => ({ ...l, tenant_id: "t" })),
    leads: [
      lead("old", { list_id: "pre", assigned_to: "ann", first_name: "Ravi", city: "Pokhara", tags: ["student"] }),
      lead("new", {
        list_id: "apps", assigned_to: "dik", branch_id: "b1", first_name: "Ravi K", email: "a@x.test",
        passport_number: "P1", tags: ["student"], custom_fields: { gpa: "3.8" }, created_at: "2026-02-01T00:00:00Z",
      }),
    ],
  };
  const t = (table: string, ...rows: Row[]) => (data[table] = rows.map((r) => ({ tenant_id: "t", lead_id: "new", ...r })));
  t("applications", { id: "app1" }, { id: "app2" });
  t("applicant_documents", { id: "doc1" });
  t("lead_consents", { id: "signed", status: "signed", deleted_at: null });
  t("lead_collaborators", { id: "c-old", lead_id: "old", user_id: "ann" }, { id: "c-new", user_id: "dik" }, { id: "c-x", user_id: "eve" });
}

const rows = (table: string) => data[table] ?? [];
const byId = (table: string, id: string) => rows(table).find((r) => r.id === id)!;
const merge = (canonicalId = "old", absorbedId = "new") => mergeLeads(db, { tenantId: "t", canonicalId, absorbedId, mergedBy: null, source: "manual" });

beforeEach(() => {
  failOn = null;
  slow = null;
  seed();
});

describe("which lead is further", () => {
  const further = (other: string | null, kept: string | null) => isFurtherAlong({ list_id: other }, { list_id: kept }, LISTS as FunnelList[]);

  it("follows the funnel order, and a tie goes to the kept lead", () => {
    const order = ["pre", "qual", "pros", "apps"];
    for (const [i, a] of order.entries()) for (const [j, b] of order.entries()) expect(further(a, b)).toBe(i > j);
  });

  it("archive, delete, staging and no stage are behind any real stage", () => {
    for (const off of ["arch", "del", "stag", null]) {
      expect(further("pre", off)).toBe(true);
      expect(further(off, "pre")).toBe(false);
      expect(further(off, "del")).toBe(false);
    }
  });

  it("suggests the further lead, and on a tie the older", () => {
    const a = { id: "a", list_id: "pre", created_at: "2026-02-01T00:00:00Z" };
    const b = { id: "b", list_id: "apps", created_at: "2026-03-01T00:00:00Z" };
    expect(suggestKept(a, b, LISTS as FunnelList[])).toBe("b");
    expect(suggestKept({ ...a, list_id: "apps" }, b, LISTS as FunnelList[])).toBe("a");
  });
});

describe("fields", () => {
  const patch = (kept: Row, other: Row, further = false) => buildMergePatch(lead("k", kept) as unknown as Lead, lead("o", other) as unknown as Lead, further);

  it("a paid fee beats an unpaid one, whichever side it is on", () => {
    const paid = { pre_app_fee_status: "paid", pre_app_fee_amount: 100 };
    const unpaid = { pre_app_fee_status: "unpaid", pre_app_fee_amount: null };
    expect(patch(unpaid, paid)).toMatchObject(paid);
    expect(patch(paid, unpaid, true)).not.toHaveProperty("pre_app_fee_status");
  });

  it.each([[false], [true]])("an empty owner or branch is filled from the other lead (other further: %s)", (further) => {
    const owned = { assigned_to: "u1", branch_id: "b1" };
    expect(patch({}, owned, further)).toMatchObject(owned);
    expect(patch(owned, {}, further)).not.toHaveProperty("assigned_to");
    expect(patch(owned, {}, further)).not.toHaveProperty("branch_id");
  });

  it("two owners: the further lead's, and the kept lead's on a tie", () => {
    const [a, b] = [{ assigned_to: "ann" }, { assigned_to: "bob" }];
    expect(patch(a, b, true)).toMatchObject(b);
    expect(patch(a, b, false)).not.toHaveProperty("assigned_to");
  });

  it("never joins tags, never copies an empty owner or a new source over the old one", () => {
    const p = patch({ assigned_to: "ann", tags: ["a"], intake_source: "walk-in" }, { list_id: "apps", tags: ["b"], intake_source: "web" }, true);
    expect(p).toMatchObject({ list_id: "apps", tags: ["b"] });
    expect(p).not.toHaveProperty("assigned_to");
    expect(p).not.toHaveProperty("intake_source");
  });
});

describe("the client's case", () => {
  it.each([["old", "new"], ["new", "old"]])("keeping %s: everything ends up on it", async (kept, gone) => {
    await merge(kept, gone);

    expect(byId("leads", kept)).toMatchObject({
      list_id: "apps", assigned_to: "dik", branch_id: "b1", passport_number: "P1", email: "a@x.test",
      first_name: "Ravi K", city: "Pokhara", custom_fields: { gpa: "3.8" }, deleted_at: null,
    });
    expect(byId("leads", gone)).toMatchObject({ merged_into: kept });
    expect(byId("leads", gone).deleted_at).toBeTruthy();
    for (const table of ["applications", "applicant_documents", "lead_consents"]) {
      expect(rows(table).map((r) => r.lead_id)).toEqual(rows(table).map(() => kept));
    }
    // the counselor who is no longer assignee, and everyone else, stay on the lead
    expect(rows("lead_collaborators").filter((r) => r.lead_id === kept).map((r) => r.user_id).sort()).toEqual(["ann", "dik", "eve"]);
  });

  it("undo puts rows and fields back", async () => {
    const before = structuredClone({ leads: data.leads, apps: data.applications, people: data.lead_collaborators });
    const { mergeId } = await merge();
    await undoMerge(db, mergeId, "t");

    expect(data.applications).toEqual(before.apps);
    expect(byId("leads", "old")).toMatchObject({ list_id: "pre", assigned_to: "ann", city: "Pokhara", first_name: "Ravi", email: null });
    expect(byId("leads", "new")).toMatchObject({ deleted_at: null, merged_into: null });
    expect(data.lead_collaborators).toEqual(before.people);
  });

  it("an old merge record still undoes", async () => {
    data.lead_notes = [{ id: "n1", lead_id: "old" }];
    data.lead_merges = [{ id: "m1", tenant_id: "t", canonical_id: "old", absorbed_id: "new", undone_at: null, synthesized_submission_id: null, field_patch: {}, repointed_ids: { lead_notes: ["n1"] } }];
    await undoMerge(db, "m1", "t");
    expect(byId("lead_notes", "n1").lead_id).toBe("new");
  });
});

describe("one per lead", () => {
  const both = (table: string, a: Row, b: Row) => (data[table] = [{ tenant_id: "t", id: "kept-row", lead_id: "old", ...a }, { tenant_id: "t", id: "other-row", lead_id: "new", ...b }]);
  const on = (table: string, id: string) => byId(table, id).lead_id;

  it("same branch, class, message batch, offering or opt-out channel: the second row stays behind", async () => {
    const cases: [string, Row][] = [
      ["lead_branches", { branch_id: "b1", is_origin: false }],
      ["class_enrollments", { class_id: "c1", enrollment_type: "regular", deleted_at: null }],
      ["email_messages", { source_id: "s1" }],
      ["sms_messages", { blast_id: "s1" }],
      ["investor_commitments", { offering_id: "o1", deleted_at: null }],
      ["lead_auto_enroll_optouts", { channel: "email" }],
    ];
    for (const [table, row] of cases) both(table, row, row);
    await merge();
    for (const [table] of cases) expect([table, on(table, "other-row")]).toEqual([table, "new"]);
  });

  it("different ones all move; a second origin branch stops being the origin", async () => {
    both("lead_branches", { branch_id: "b1", is_origin: true }, { branch_id: "b2", is_origin: true });
    both("lead_auto_enroll_optouts", { channel: "email" }, { channel: "sms" });
    const { mergeId } = await merge();
    expect(byId("lead_branches", "other-row")).toMatchObject({ lead_id: "old", is_origin: false });
    expect(on("lead_auto_enroll_optouts", "other-row")).toBe("old");
    await undoMerge(db, mergeId, "t");
    expect(byId("lead_branches", "other-row")).toMatchObject({ lead_id: "new", is_origin: true });
  });

  it("two unsigned consents: the further lead's stays live, the other link is cancelled", async () => {
    both("lead_consents", { status: "sent", deleted_at: null }, { status: "sent", deleted_at: null });
    await merge();
    expect(byId("lead_consents", "kept-row").deleted_at).toBeTruthy();
    expect(byId("lead_consents", "other-row")).toMatchObject({ lead_id: "old", deleted_at: null });
  });

  it("two active message plans: the further lead's carries on, the other stays stopped even after undo", async () => {
    both("sequence_enrollments", { channel: "email", status: "active" }, { channel: "email", status: "active" });
    both("sequence_enrollment_queue", { channel: "email", status: "waiting" }, { channel: "email", status: "waiting" });
    data.sequence_step_drafts = [{ tenant_id: "t", id: "d1", lead_id: "old", enrollment_id: "kept-row", status: "pending" }];
    const { mergeId } = await merge();

    expect(byId("sequence_enrollments", "kept-row")).toMatchObject({ status: "unenrolled" });
    expect(byId("sequence_enrollments", "other-row")).toMatchObject({ status: "active", lead_id: "old" });
    expect(byId("sequence_enrollment_queue", "kept-row")).toMatchObject({ status: "cancelled" });
    expect(byId("sequence_step_drafts", "d1").status).toBe("skipped");

    await undoMerge(db, mergeId, "t");
    expect(byId("sequence_enrollments", "kept-row").status).toBe("unenrolled");
    expect(byId("sequence_enrollment_queue", "kept-row").status).toBe("cancelled");
  });

  it("two applications for the same university are both kept", async () => {
    both("applications", { university: "u" }, { university: "u" });
    await merge();
    expect(rows("applications").map((r) => r.lead_id)).toEqual(["old", "old"]);
  });
});

describe("both leads in the same class (EDGEX-327)", () => {
  const row = (id: string, lead_id: string, extra: Row = {}) => ({
    id, lead_id, tenant_id: "t", class_id: "c1", enrollment_type: "actual", deleted_at: null,
    fee_paid: false, fee_amount: null, notes: null, status: "active", ...extra,
  });
  const day = (id: string, enrollment_id: string, session_date: string) => ({ id, enrollment_id, session_date, tenant_id: "t" });
  const enroll = (k: Row = {}, h: Row = {}) => (data.class_enrollments = [row("K", "old", k), row("H", "new", h)]);
  const K = () => byId("class_enrollments", "K");

  it("paid on the hidden lead: the kept one is paid with that amount", async () => {
    enroll({ fee_amount: 500 }, { fee_paid: true, fee_amount: 900 });
    await merge();
    expect(K()).toMatchObject({ lead_id: "old", fee_paid: true, fee_amount: 900 });
    expect(byId("class_enrollments", "H")).toMatchObject({ lead_id: "new", fee_paid: true, fee_amount: 900 });
  });

  it("paid on the kept lead stays paid; both unpaid take the further lead's amount unless it is empty", async () => {
    enroll({ fee_paid: true, fee_amount: 900 }, { fee_amount: 500 });
    await merge();
    expect(K()).toMatchObject({ fee_paid: true, fee_amount: 900 });
    seed();
    enroll({ fee_amount: 500 }, { fee_amount: 700 });
    await merge();
    expect(K().fee_amount).toBe(700); // "new" is further along
    seed();
    enroll({ fee_amount: 500 }, {});
    await merge();
    expect(K().fee_amount).toBe(500);
  });

  it.each([
    ["first", "second", "first\nsecond"],
    ["same", "same", "same"],
    ["mine", null, "mine"],
    [null, "theirs", "theirs"],
  ])("notes %s + %s", async (mine, theirs, expected) => {
    enroll({ notes: mine }, { notes: theirs });
    await merge();
    expect(K().notes).toBe(expected);
  });

  it("inactive and active make active", async () => {
    enroll({ status: "inactive" }, {});
    await merge();
    expect(K().status).toBe("active");
  });

  it("a demo and an actual enrollment stay two rows, nothing combined", async () => {
    enroll({ enrollment_type: "demo" }, { fee_paid: true, fee_amount: 900 });
    await merge();
    expect(rows("class_enrollments").map((r) => [r.id, r.lead_id, r.fee_paid])).toEqual([["K", "old", false], ["H", "old", true]]);
  });

  const paidWithAttendance = () => {
    enroll({ notes: "mine" }, { fee_paid: true, fee_amount: 900, notes: "theirs" });
    data.class_attendance = [day("k1", "K", "2026-01-01"), day("h1", "H", "2026-01-01"), day("h2", "H", "2026-01-02")];
  };
  const on = () => rows("class_attendance").map((a) => [a.id, a.enrollment_id]);

  it("moves attendance, except a date both have, and undo gives everything back", async () => {
    paidWithAttendance();
    const before = structuredClone([data.class_enrollments, data.class_attendance]);
    const { mergeId } = await merge();
    expect(on()).toEqual([["k1", "K"], ["h1", "H"], ["h2", "K"]]);
    await undoMerge(db, mergeId, "t");
    expect([data.class_enrollments, data.class_attendance]).toEqual(before);
  });

  it("a fee changed by staff after the merge survives the undo", async () => {
    paidWithAttendance();
    const { mergeId } = await merge();
    K().fee_amount = 1000;
    await undoMerge(db, mergeId, "t");
    expect(K()).toMatchObject({ fee_paid: true, fee_amount: 1000, notes: "mine" });
  });

  it("a failure in the middle puts the enrollment and attendance back", async () => {
    paidWithAttendance();
    const before = structuredClone([data.class_enrollments, data.class_attendance]);
    failOn = { table: "applications", op: "update" };
    await expect(merge()).rejects.toThrow("boom");
    expect([data.class_enrollments, data.class_attendance]).toEqual(before);
  });
});

describe("when something fails", () => {
  it.each([
    ["applicant_documents", "update"],
    ["lead_collaborators", "insert"],
    ["lead_lists", "select"],
    ["leads", "update"],
  ])("%s %s: the other lead is not hidden, moved rows go back, an error is returned", async (table, op) => {
    // the lead update fails once, so that putting back can still write
    let failures = 0;
    failOn = { table, op };
    if (table === "leads") {
      const real = db.from.bind(db);
      failOn = null;
      vi.spyOn(db, "from").mockImplementation(((name: string) => {
        const q = real(name) as unknown as { update: (p: Row) => unknown };
        if (name === "leads") {
          const update = q.update;
          q.update = (p: Row) => (failures++ === 0 ? { eq: () => ({ eq: () => Promise.resolve({ data: null, error: { message: "boom" } }) }) } : update(p));
        }
        return q;
      }) as unknown as typeof db.from);
    }

    await expect(merge()).rejects.toThrow("boom");
    vi.restoreAllMocks();

    expect(byId("leads", "new")).toMatchObject({ deleted_at: null, list_id: "apps" });
    expect(byId("leads", "old")).toMatchObject({ list_id: "pre", assigned_to: "ann" });
    for (const t of ["applications", "applicant_documents", "lead_consents"]) expect(rows(t).every((r) => r.lead_id === "new")).toBe(true);
    expect(rows("lead_collaborators").map((r) => r.id).sort()).toEqual(["c-new", "c-old", "c-x"]);
  });

  it("waits for moves still running before putting back", async () => {
    failOn = { table: "applications", op: "update" };
    slow = { table: "applicant_documents", op: "update" };
    await expect(merge()).rejects.toThrow("boom");
    await new Promise((done) => setTimeout(done, 40)); // a move not waited for would land now
    expect(rows("applicant_documents").map((r) => r.lead_id)).toEqual(["new"]);
    expect(byId("leads", "new").deleted_at).toBeNull();
  });

  it("a read fails while the submission is still being written: no submission row is left", async () => {
    failOn = { table: "applications", op: "select" };
    slow = { table: "lead_submissions", op: "insert" };
    await expect(merge()).rejects.toThrow("boom");
    await new Promise((done) => setTimeout(done, 40));
    expect(rows("lead_submissions")).toEqual([]);
  });

  it("moves more than 1,000 rows", async () => {
    data.audit_logs = Array.from({ length: 1500 }, (_, i) => ({ id: `a${i}`, tenant_id: "t", entity_type: "lead", entity_id: "new" }));
    await merge();
    expect(rows("audit_logs").filter((r) => r.entity_id === "old").length).toBeGreaterThanOrEqual(1500);
  });
});
