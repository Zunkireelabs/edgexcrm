// EDGEX-281: leads/page — education's New Leads is part of the All leads master view for owner/admin only. Everything the page loads is mocked; no DB.
import { describe, it, expect, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({ role: "admin" as string, getLeadsPage: null as unknown as ReturnType<typeof vi.fn> }));

vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); }, notFound: () => { throw new Error("NOTFOUND"); } }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: async () => {
    const chain: unknown = new Proxy(() => chain, {
      get: (_t, prop) => (prop === "then" ? (res: (v: unknown) => void) => res({ data: null, error: null }) : () => chain),
      apply: () => chain,
    });
    return { from: () => chain };
  },
}));
const LISTS = [
  { id: "l-new", slug: "new-leads", name: "New Leads", pipeline_id: null, is_staging: true, is_archive: false, is_intake: false, sort_order: 0, access: { mode: "all" }, color: "#000" },
  { id: "l-qc", slug: "migration-qc", name: "Migration (QC)", pipeline_id: null, is_staging: true, is_archive: false, is_intake: false, sort_order: 1, access: { mode: "all" }, color: "#000" },
  { id: "l-q", slug: "qualified", name: "Qualified", pipeline_id: null, is_staging: false, is_archive: false, is_intake: false, sort_order: 2, access: { mode: "all" }, color: "#000" },
];
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentUserTenant: async () => ({
    tenant: { id: "t1", industry_id: "education_consultancy" }, userId: "u1", role: state.role, branchId: null, positionSlug: null, positionId: null,
    permissions: { leadScope: "all", canEditLeads: true, canExport: true, baseTier: state.role, nav: null, pipelineAccess: "all", listAccess: "all" },
    entitlements: { maxBranches: 1 },
  }),
  getLeadsPage: (...a: unknown[]) => state.getLeadsPage(...a),
  getLeadListsByTenant: async () => LISTS,
  getTeamMembers: async () => [],
  getPipelineStages: async () => [],
  getFormConfigsForTenant: async () => [],
  getBranches: async () => [],
  getListPipeline: async () => null,
  getOpenTaskLeadIds: async () => new Set(),
  getChecklistCounts: async () => ({}),
  getTaskCounts: async () => ({}),
}));
vi.mock("@/lib/leads/collaborators", () => ({ getLeadCollaboratorsMapForLeads: async () => ({}) }));
vi.mock("@/lib/leads/aggregates", () => ({
  getLeadAggregates: vi.fn(async () => ({ total: 0, list: {}, listStatusCounts: {} })),
  listStatusKey: (a: string, b: string) => `${a}:${b}`,
}));
vi.mock("@/lib/api/permissions", async (orig) => ({
  ...(await orig<typeof import("@/lib/api/permissions")>()),
  canSeeNav: () => true,
  canAccessList: () => true,
}));
vi.mock("@/lib/leads/assignable", () => ({ filterAssignableMembersByChain: () => [] }));
vi.mock("@/components/dashboard/leads-table", () => ({ LeadsTable: () => null }));

import LeadsPage from "./page";

async function excludedFor(role: string) {
  state.role = role;
  state.getLeadsPage = vi.fn(async () => ({ leads: [], total: 0 }));
  await LeadsPage({ searchParams: Promise.resolve({}) });
  const scope = state.getLeadsPage.mock.calls[0][1] as { excludeListIds?: string[] };
  return scope.excludeListIds;
}

beforeEach(() => { state.role = "admin"; });

describe("leads/page master view and New Leads (EDGEX-281)", () => {
  it("owner/admin: All leads no longer excludes New Leads; Migration QC stays hidden", async () => {
    expect(await excludedFor("admin")).toEqual(["l-qc"]);
    expect(await excludedFor("owner")).toEqual(["l-qc"]);
  });
  it("a staff user's All leads still excludes New Leads (and Migration QC)", async () => {
    expect(await excludedFor("staff")).toEqual(["l-new", "l-qc"]);
  });
});
