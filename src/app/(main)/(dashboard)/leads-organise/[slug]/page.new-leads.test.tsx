// EDGEX-281: the old /leads-organise/new-leads address sends owner/admin to the central Leads page; a branch manager (who can't open
// that page) stays on it, and other staging lists are untouched. Everything the page loads is mocked; no DB.
import { describe, it, expect, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({ role: "admin" as string, leadScope: "all" as string, industry: "education_consultancy" as string }));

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
  { id: "l-new", slug: "new-leads", name: "New Leads", is_staging: true, is_archive: false, sort_order: 0, access: { mode: "all" } },
  { id: "l-qc", slug: "migration-qc", name: "Migration (QC)", is_staging: true, is_archive: false, sort_order: 1, access: { mode: "all" } },
];
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentUserTenant: async () => ({
    tenant: { id: "t1", industry_id: state.industry }, userId: "u1", role: state.role, branchId: "b1", positionSlug: null, positionId: null,
    permissions: { leadScope: state.leadScope, canEditLeads: true, canExport: true, baseTier: state.role, nav: null, pipelineAccess: "all", listAccess: "all" },
    entitlements: { maxBranches: 1 },
  }),
  getLeads: async () => [],
  getLeadListsByTenant: async () => LISTS,
  getTeamMembers: async () => [],
  getPipelineStages: async () => [],
  getFormConfigsForTenant: async () => [],
  getBranches: async () => [],
  getImportSourceReconciliation: async () => [],
  getTeamMembersWithPositions: async () => [],
}));
vi.mock("@/lib/leads/collaborators", () => ({ getLeadCollaboratorsMapForLeads: async () => ({}) }));
vi.mock("@/lib/api/permissions", async (orig) => ({ ...(await orig<typeof import("@/lib/api/permissions")>()), canAccessList: () => true, leadQueryScope: () => ({}) }));
vi.mock("@/lib/leads/assignable", () => ({ filterAssignableMembersByChain: () => [] }));
vi.mock("@/components/dashboard/leads-table", () => ({ LeadsTable: () => null }));
vi.mock("@/components/dashboard/leads-organise/reconciliation-panel", () => ({ ReconciliationPanel: () => null }));

import Page from "./page";

const open = (slug: string) => Page({ params: Promise.resolve({ slug }) });

beforeEach(() => { state.role = "admin"; state.leadScope = "all"; state.industry = "education_consultancy"; });

describe("leads-organise/[slug] old New Leads address (EDGEX-281)", () => {
  it("owner/admin on New Leads are sent to /leads?list=new-leads", async () => {
    await expect(open("new-leads")).rejects.toThrow("REDIRECT:/leads?list=new-leads");
    state.role = "owner";
    await expect(open("new-leads")).rejects.toThrow("REDIRECT:/leads?list=new-leads");
  });
  it("a branch manager (team scope, not admin) stays on the old page", async () => {
    state.role = "staff"; state.leadScope = "team";
    await expect(open("new-leads")).resolves.toBeTruthy();
  });
  it("Migration (QC) is never redirected, and another industry's new-leads is left alone", async () => {
    await expect(open("migration-qc")).resolves.toBeTruthy();
    state.industry = "it_agency";
    await expect(open("new-leads")).resolves.toBeTruthy();
  });
});
