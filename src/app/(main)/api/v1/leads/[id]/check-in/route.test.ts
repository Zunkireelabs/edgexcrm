import { describe, it, expect, vi, beforeEach } from "vitest";

const GLOBAL = "branch-global";
const KTM = "branch-ktm";
const JANAKPUR = "branch-janakpur";

const state = {
  lead: { branch_id: GLOBAL } as { branch_id: string | null },
  assigneeBranch: KTM as string | null,
  updates: [] as Record<string, unknown>[],
  inserts: [] as string[],
  frontDesk: true,
  canView: true,
  otherTenant: false,
  leadExec: false,
  suspended: null as string | null,
  holder: null as string | null,
  listSlug: "prospects",
};
const syncOrigin = vi.fn(async () => {});

vi.mock("@/lib/api/auth", async (importOriginal) => ({
  requireLeadAccess: (await importOriginal<typeof import("@/lib/api/auth")>()).requireLeadAccess,
  authenticateRequest: async () => ({
    userId: "front-desk",
    email: "f@x.test",
    tenantId: "t1",
    industryId: "education_consultancy",
    positionSlug: state.frontDesk ? "lead-executive" : "counselor",
    permissions: state.leadExec ? { baseTier: "member", leadScope: "own", canAssignLeads: true, canEditLeads: true, pipelineAccess: "all" } : state.frontDesk ? { baseTier: "admin", pipelineAccess: "all" } : { baseTier: "member", leadScope: "own", canAssignLeads: true, pipelineAccess: "all" },
  }),
  resolvePositionSlug: async () => "counselor",
}));
vi.mock("@/lib/ai/tools/universal/lib/lead-visibility", () => ({ canViewLead: async () => state.canView }));
vi.mock("@/lib/supabase/scoped", () => ({ scopedClient: async () => ({}) }));
vi.mock("@/industries/_loader", () => ({ getFeatureAccess: () => true }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() } }));
vi.mock("@/lib/api/audit", () => ({ createAuditLog: vi.fn(async () => {}) }));
vi.mock("@/lib/leads/touch-updated-at", () => ({ touchLeadUpdatedAt: vi.fn(async () => {}) }));
vi.mock("@/lib/leads/collaborators", () => ({ addLeadCollaborator: vi.fn(async () => {}) }));
vi.mock("@/lib/leads/pipeline-stage", () => ({ getPipelineLandingStage: async () => null }));
vi.mock("@/lib/leads/prospect-qualification", () => ({
  hasProspectQualification: () => true,
  canBypassProspectQualification: () => true,
}));
vi.mock("@/industries/_shared/features/outreach/lib/stage-auto-enroll", () => ({
  onLeadsEnteredStageSafe: vi.fn(async () => {}),
}));
vi.mock("@/lib/leads/branch-membership", () => ({ getLeadMembership: async () => [], syncOriginMembership: (...a: unknown[]) => syncOrigin(...(a as [])) }));

vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: async () => ({
    from(table: string) {
      let mode: "select" | "update" | "insert" = "select";
      let payload: Record<string, unknown> = {};
      const chain: Record<string, unknown> = {
        select: () => chain,
        insert: () => ((mode = "insert"), state.inserts.push(table), chain),
        update: (p: Record<string, unknown>) => ((mode = "update"), (payload = p), chain),
        eq: () => chain,
        is: () => chain,
        limit: () => chain,
        single: async () => result(),
        maybeSingle: async () => result(),
        then: (res: (v: unknown) => unknown) => Promise.resolve(result()).then(res),
      };
      function result(): { data: unknown; error: null } {
        if (table === "leads" && mode === "update") {
          state.updates.push(payload);
          return { data: null, error: null };
        }
        if (table === "leads") {
          return { data: { id: "lead-1", list_id: null, assigned_to: state.holder, tags: ["student"], archived_at: null, deleted_at: null, branch_id: state.lead.branch_id }, error: null };
        }
        if (table === "lead_notes") return { data: { id: "note-1" }, error: null };
        if (table === "lead_lists") return { data: { id: "list-1", slug: state.listSlug, name: "Prospects", pipeline_id: null }, error: null };
        if (table === "tenant_users" && state.otherTenant) return { data: null, error: null };
        if (table === "tenant_users") return { data: { branch_id: state.assigneeBranch, role: state.assigneeBranch ? "staff" : "owner", positions: null, suspended_at: state.suspended }, error: null };
        if (table === "branches") return { data: { id: GLOBAL }, error: null };
        return { data: null, error: null };
      }
      return chain;
    },
  }),
}));

import { POST } from "./route";

function call(body: Record<string, unknown>) {
  return POST(
    new Request("http://x", { method: "POST", body: JSON.stringify(body) }) as never,
    { params: Promise.resolve({ id: "lead-1" }) },
  );
}
const leadUpdate = () => state.updates[0];

beforeEach(() => {
  state.lead = { branch_id: GLOBAL };
  state.assigneeBranch = KTM;
  state.updates = [];
  state.inserts = [];
  state.frontDesk = true;
  state.canView = true;
  state.leadExec = false;
  state.otherTenant = false;
  state.suspended = null;
  state.holder = null;
  state.listSlug = "prospects";
  syncOrigin.mockClear();
});

describe("check-in assignment moves a Global lead to the assignee's branch", () => {
  it("Global lead assigned to a counselor in KTM moves to KTM and syncs the origin row", async () => {
    await call({ move_to_stage: "prospects", assign_to_id: "counselor-ktm" });
    expect(leadUpdate()).toMatchObject({ assigned_to: "counselor-ktm", branch_id: KTM });
    expect(syncOrigin).toHaveBeenCalledWith(expect.anything(), "t1", "lead-1", KTM, "counselor-ktm");
  });

  it("a lead already in Janakpur keeps its branch when assigned to a KTM counselor", async () => {
    state.lead = { branch_id: JANAKPUR };
    await call({ move_to_stage: "prospects", assign_to_id: "counselor-ktm" });
    expect(leadUpdate()).toMatchObject({ assigned_to: "counselor-ktm" });
    expect(leadUpdate()).not.toHaveProperty("branch_id");
    expect(syncOrigin).toHaveBeenCalledWith(expect.anything(), "t1", "lead-1", JANAKPUR, "counselor-ktm");
  });

  it("assignee with no branch (owner) leaves the lead in Global", async () => {
    state.assigneeBranch = null;
    await call({ move_to_stage: "prospects", assign_to_id: "owner-1" });
    expect(leadUpdate()).toMatchObject({ assigned_to: "owner-1" });
    expect(leadUpdate()).not.toHaveProperty("branch_id");
  });
});

describe("check-in auto-promotion self-assign also moves a Global lead", () => {
  it("lead-executive checker (KTM) self-assigned on promotion to Qualified moves a Global lead to KTM", async () => {
    state.listSlug = "new"; // not yet advanced, so the lead is promoted to Qualified
    await call({});
    expect(leadUpdate()).toMatchObject({ assigned_to: "front-desk", branch_id: KTM });
    expect(syncOrigin).toHaveBeenCalledWith(expect.anything(), "t1", "lead-1", KTM, "front-desk");
  });
});

describe("EDGEX-307: who may check in and name a counselor", () => {
  it("someone who can't open the lead gets 404 and nothing is saved", async () => {
    Object.assign(state, { frontDesk: false, canView: false });
    expect((await call({})).status).toBe(404);
    expect(state.inserts).toEqual([]);
  });
  it("a non-front-desk pick on an unassigned lead is refused before the note", async () => {
    state.frontDesk = false;
    expect((await call({ assign_to_id: "counselor-ktm" })).status).toBe(403);
    expect(state.inserts).toEqual([]);
  });
  it("without a pick the visit is recorded and the lead stays unassigned", async () => {
    Object.assign(state, { frontDesk: false, listSlug: "qualified" });
    expect((await call({})).status).toBe(200);
    expect(state.inserts).toContain("lead_notes");
    expect(leadUpdate()?.assigned_to).toBeUndefined();
  });
  it("a lead executive can't replace a counselor they couldn't replace on the lead page", async () => {
    Object.assign(state, { leadExec: true, holder: "someone-else" });
    expect((await call({ move_to_stage: "prospects", assign_to_id: "counselor-ktm" })).status).toBe(403);
    expect(state.inserts).toEqual([]);
  });
  it("a choice not allowed for the stage saves no note", async () => {
    // A counselor in Qualified: that stage is for lead executives and branch managers.
    expect((await call({ move_to_stage: "qualified", assign_to_id: "counselor-ktm" })).status).toBe(422);
    expect(state.inserts).toEqual([]);
  });
  it("a target from another tenant saves no note", async () => {
    state.otherTenant = true;
    expect((await call({ move_to_stage: "prospects", assign_to_id: "stranger" })).status).toBe(422);
    expect(state.inserts).toEqual([]);
  });
  it("a suspended choice saves no note", async () => {
    state.suspended = "2026-01-01";
    expect((await call({ move_to_stage: "prospects", assign_to_id: "counselor-ktm" })).status).toBe(422);
    expect(state.inserts).toEqual([]);
  });
  it("sending the current holder back is not a choice, so an ordinary visit still records", async () => {
    Object.assign(state, { frontDesk: false, holder: "counselor-ktm" });
    expect((await call({ assign_to_id: "counselor-ktm" })).status).toBe(200);
    expect(state.inserts).toContain("lead_notes");
  });
});
