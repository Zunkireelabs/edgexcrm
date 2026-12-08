import { describe, it, expect, vi, beforeEach } from "vitest";

// EDGEX-216: education tenants have no Pipeline page; every other industry's page is untouched.
const state = vi.hoisted(() => ({ tenant: null as unknown, redirects: [] as string[], canSee: true }));

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    state.redirects.push(to);
    throw new Error(`REDIRECT:${to}`);
  },
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentUserTenant: async () => state.tenant,
  getPipelineStages: vi.fn(), getLeadsPage: vi.fn(), getTeamMembers: vi.fn(), getPipelines: vi.fn(),
  getLeadListsByTenant: vi.fn(), getLeads: vi.fn(), getBranchIds: vi.fn(), getChecklistCounts: vi.fn(), getTaskCounts: vi.fn(),
}));
vi.mock("@/lib/leads/aggregates", () => ({ getLeadAggregates: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/components/pipeline/KanbanBoard", () => ({ KanbanBoard: () => null }));
vi.mock("@/components/pipeline/PipelineSelector", () => ({ PipelineSelector: () => null }));
vi.mock("@/components/pipeline/PipelineViewToggle", () => ({ PipelineViewToggle: () => null }));
vi.mock("@/components/pipeline/ListFunnelBoard", () => ({ ListFunnelBoard: () => null }));
vi.mock("@/lib/api/permissions", async (orig) => ({ ...(await orig<typeof import("@/lib/api/permissions")>()), canSeeNav: () => state.canSee }));

import PipelinePage from "./page";

const tenantOf = (industry_id: string) => ({ tenant: { id: "t1", industry_id }, permissions: {}, userId: "u1", branchId: null, role: "admin", entitlements: { maxBranches: 1 } });
const run = () => PipelinePage({ searchParams: Promise.resolve({}) }).then(() => null, (e: Error) => e.message);

beforeEach(() => {
  state.redirects = [];
  state.canSee = true;
});

describe("/pipeline page", () => {
  it("education tenant -> redirect('/leads') before anything else loads", async () => {
    state.tenant = tenantOf("education_consultancy");
    expect(await run()).toBe("REDIRECT:/leads");
    expect(state.redirects).toEqual(["/leads"]);
  });
  it("education tenant that could not see the page anyway still goes to /leads (the education check comes first)", async () => {
    state.tenant = tenantOf("education_consultancy");
    state.canSee = false;
    expect(await run()).toBe("REDIRECT:/leads");
  });
  it("signed out -> /login (unchanged)", async () => {
    state.tenant = null;
    expect(await run()).toBe("REDIRECT:/login");
  });
  it("other industries are NOT sent to /leads: it_agency / real_estate go on to the page's own checks", async () => {
    for (const industry of ["it_agency", "real_estate", "travel_agency"]) {
      state.redirects = [];
      state.tenant = tenantOf(industry);
      state.canSee = false; // stop at the page's existing nav check, before any data loading
      expect(await run()).toBe("REDIRECT:/dashboard");
      expect(state.redirects).toEqual(["/dashboard"]);
    }
  });
});
