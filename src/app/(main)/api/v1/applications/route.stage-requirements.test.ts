import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

// EDGEX-270: creating an application straight into a later stage needs the same "still needed" items as moving there from the
// first active stage. 422 and nothing inserted for everyone but an owner (EDGEX-183), who skips it and has it noted.

const h = vi.hoisted(() => ({ role: "admin", inserted: null as Record<string, unknown> | null, noteMock: vi.fn() }));

vi.mock("@/lib/api/auth", () => ({
  authenticateRequest: vi.fn(async () => ({
    userId: "user-1", email: "boss@example.com", tenantId: "tenant-1", role: h.role, industryId: "education_consultancy",
    positionSlug: null, branchId: null, permissions: { baseTier: "admin", leadScope: "all", canManageApplications: true },
  })),
  requireLeadBranchAccess: () => true,
  getClientIp: () => "127.0.0.1",
}));
vi.mock("@/industries/_loader", () => ({ getFeatureAccess: () => true }));
vi.mock("@/lib/api/permissions", () => ({ shouldRestrictToSelf: () => false, canManageApplications: () => true }));
vi.mock("@/lib/api/applications", () => ({ canCreateOrReorderApplications: () => true }));
vi.mock("@/lib/leads/branch-membership", () => ({ getLeadMembership: async () => [] }));
vi.mock("@/lib/leads/profile-completeness", () => ({ checkLeadProfileCompleteness: async () => ({ complete: true, missing: [] }) }));
vi.mock("@/lib/leads/create-lead-note", () => ({ createLeadNote: (...a: unknown[]) => h.noteMock(...a) }));
vi.mock("@/lib/api/audit", () => ({ createAuditLog: async () => {}, emitEvent: async () => {} }));
vi.mock("@/lib/logger", () => ({ createRequestLogger: () => ({ info() {}, error() {}, warn() {} }), logger: { error() {}, info() {}, warn() {} } }));
vi.mock("@/lib/applications/pipeline-resolution", () => ({ alignStageToCountryPipeline: async () => ({ stageId: "st-applied", stageSlug: "applied", pipelineId: null }) }));

const PIPE = [
  { id: "st-short", slug: "shortlisted", name: "Shortlisted", position: 1, terminal_type: null, pipeline_id: "p" },
  { id: "st-docs", slug: "documents_pending", name: "Documents Pending", position: 2, terminal_type: null, pipeline_id: "p" },
  { id: "st-applied", slug: "applied", name: "Applied", position: 3, terminal_type: null, pipeline_id: "p" },
];

function fakeClient() {
  return {
    from(table: string) {
      const b: Record<string, unknown> = {};
      let byPipeline = false;
      for (const m of ["select", "is", "in", "order", "limit", "update", "delete"]) b[m] = () => b;
      b.eq = (col: string) => { if (col === "pipeline_id") byPipeline = true; return b; };
      b.insert = (row: Record<string, unknown>) => { if (table === "applications") h.inserted = row; return b; };
      const one = async () => {
        if (table === "leads") return { data: { id: "lead-1", assigned_to: "user-1", branch_id: null, lead_type: "prospect", pre_app_fee_status: "claimed" }, error: null };
        if (table === "consent_templates") return { data: { is_active: false }, error: null };
        if (table === "application_stages") return { data: PIPE[2], error: null };
        if (table === "applications") return { data: h.inserted ? { id: "app-new", ...h.inserted } : null, error: null };
        return { data: null, error: null };
      };
      b.maybeSingle = one;
      b.single = one;
      b.then = (resolve: (v: unknown) => unknown) => resolve({ data: table === "application_stages" && byPipeline ? PIPE : null, error: null });
      return b;
    },
  };
}
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: async () => fakeClient() }));
vi.mock("@/lib/supabase/scoped", () => ({ scopedClient: async () => fakeClient() }));

import { POST } from "./route";

const post = (body: Record<string, unknown>) =>
  POST(new Request("http://localhost/api", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ lead_id: "lead-1", university_name: "Uni", program_name: "Prog", ...body }) }) as unknown as NextRequest);

beforeEach(() => { h.role = "admin"; h.inserted = null; h.noteMock.mockReset(); h.noteMock.mockResolvedValue({ kind: "ok", note: { id: "n1" } }); });

describe("POST /api/v1/applications into a later stage (EDGEX-270)", () => {
  it("blocked: 422 naming what is missing, nothing inserted", async () => {
    const res = await post({ stage_id: "st-applied" });
    expect(res.status).toBe(422);
    const { error } = await res.json();
    expect(error.code).toBe("STAGE_REQUIREMENTS");
    expect(error.message).toBe("Still needed before Applied: Degree level, Field of study, Application fee paid");
    expect(h.inserted).toBeNull();
  });

  it("passes when the new application brings everything", async () => {
    const res = await post({ stage_id: "st-applied", intake_term: "Sep 2027", degree_level: "Master", field_of_study: "IT", application_fee_paid: true });
    expect(res.status).toBe(201);
    expect(h.inserted).toMatchObject({ stage_id: "st-applied" });
  });

  it("an owner skips it, and the lead note names what was skipped", async () => {
    h.role = "owner";
    const res = await post({ stage_id: "st-applied" });
    expect(res.status).toBe(201);
    const [, , input] = h.noteMock.mock.calls[0] as [unknown, string, { content: string }];
    expect(input.content).toBe("Application created by boss@example.com without Degree level / Field of study / Application fee paid");
  });

  it("no stage sent (the default stage): not checked", async () => {
    const res = await post({});
    expect(res.status).toBe(201);
  });
});
