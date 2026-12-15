import { describe, it, expect } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";
import { attachLeadStages } from "./lead-stage";

const T = "t1";
const seed = () =>
  fakeSupabase({
    leads: [
      { id: "L1", tenant_id: T, list_id: "S1", deleted_at: null },
      { id: "L2", tenant_id: T, list_id: null, deleted_at: null },
      { id: "L3", tenant_id: T, list_id: "S1", deleted_at: "2026-01-01" },
      { id: "L4", tenant_id: T, list_id: "S2", deleted_at: null },
    ],
    lead_lists: [
      { id: "S1", tenant_id: T, name: "Qualified", slug: "qualified", color: null, is_staging: false, is_archive: false },
      { id: "S2", tenant_id: T, name: "Migration QC", slug: "migration-qc", color: null, is_staging: true, is_archive: false },
    ],
  });
const run = (db: ReturnType<typeof seed>, ids: (string | null)[], over: { role?: string; visibleLeadIds?: string[] | null } = {}) =>
  attachLeadStages(ids.map((lead_id, i) => ({ id: `c${i}`, lead_id })), {
    db: db.db as never, tenantId: T, role: over.role ?? "admin", visibleLeadIds: over.visibleLeadIds ?? null,
  });

describe("attachLeadStages (EDGEX-277)", () => {
  it("adds the Stage of a linked lead", async () => {
    const [r] = await run(seed(), ["L1"]);
    expect(r.lead_stage).toEqual({ name: "Qualified", slug: "qualified", color: null });
  });
  it("no list_id, deleted lead or unknown lead → plain Lead (name null)", async () => {
    const out = await run(seed(), ["L2", "L3", "nope"]);
    expect(out.map((r) => r.lead_stage?.name)).toEqual([null, null, null]);
  });
  it("leaves unlinked chats without a tag", async () => {
    const [r] = await run(seed(), [null]);
    expect(r.lead_stage).toBeUndefined();
  });
  it("restricted caller gets a Stage only for visible leads", async () => {
    const out = await run(seed(), ["L1", "L1"], { visibleLeadIds: [] });
    expect(out[0].lead_stage?.name).toBeNull();
    const ok = await run(seed(), ["L1"], { visibleLeadIds: ["L1"] });
    expect(ok[0].lead_stage?.name).toBe("Qualified");
  });
  it("admin-only Stage is named for admins, hidden from everyone else", async () => {
    expect((await run(seed(), ["L4"], { role: "owner" }))[0].lead_stage?.name).toBe("Migration QC");
    expect((await run(seed(), ["L4"], { role: "counselor" }))[0].lead_stage?.name).toBeNull();
  });
  it("makes no queries when nothing is linked, and two otherwise", async () => {
    const none = seed();
    await run(none, [null]);
    expect(none.calls).toHaveLength(0);
    const some = seed();
    await run(some, ["L1", "L2", "L4"]);
    expect(some.calls.map((c) => c.table).sort()).toEqual(["lead_lists", "leads"]);
  });
});
