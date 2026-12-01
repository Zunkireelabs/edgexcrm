import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

// EDGEX-183 — owners skip the three application-create gates (consent, profile, fee); every other role is
// blocked exactly as before. Uses the REAL readiness helper; only its collaborators are faked. An audit note
// is written (via createLeadNote) only when an owner actually skipped a check that WOULD have blocked.

const h = vi.hoisted(() => ({
  role: "owner",
  consentActive: true,
  consentSigned: true,
  profileComplete: true,
  feeEntered: true,
  inserted: null as Record<string, unknown> | null,
  noteMock: vi.fn(),
  loggerError: vi.fn(),
}));

vi.mock("@/lib/api/auth", () => ({
  authenticateRequest: vi.fn(async () => ({
    userId: "user-1",
    email: "boss@example.com",
    tenantId: "tenant-1",
    role: h.role,
    industryId: "education_consultancy",
    positionSlug: null,
    branchId: null,
    permissions: { baseTier: "admin", leadScope: "all", canManageApplications: true },
  })),
  requireLeadBranchAccess: () => true,
  getClientIp: () => "127.0.0.1",
}));
vi.mock("@/industries/_loader", () => ({ getFeatureAccess: () => true }));
vi.mock("@/lib/api/permissions", () => ({ shouldRestrictToSelf: () => false, canManageApplications: () => true }));
vi.mock("@/lib/api/applications", () => ({ canCreateOrReorderApplications: () => true }));
vi.mock("@/lib/leads/branch-membership", () => ({ getLeadMembership: async () => [] }));
vi.mock("@/lib/leads/collaborators", () => ({ isLeadCollaborator: async () => false }));
vi.mock("@/lib/leads/profile-completeness", () => ({
  checkLeadProfileCompleteness: async () =>
    h.profileComplete ? { complete: true, missing: [] } : { complete: false, missing: ["Email"] },
}));
vi.mock("@/lib/leads/create-lead-note", () => ({ createLeadNote: (...a: unknown[]) => h.noteMock(...a) }));
vi.mock("@/lib/leads/touch-updated-at", () => ({ touchLeadUpdatedAt: async () => {} }));
vi.mock("@/lib/api/audit", () => ({ createAuditLog: async () => {}, emitEvent: async () => {} }));
vi.mock("@/lib/logger", () => ({
  createRequestLogger: () => ({ info() {}, error() {}, warn() {} }),
  logger: { error: (...a: unknown[]) => h.loggerError(...a), info() {}, warn() {} },
}));
vi.mock("@/lib/applications/pipeline-resolution", () => ({
  alignStageToCountryPipeline: async () => ({ stageId: "stage-sent", stageSlug: "sent", pipelineId: null }),
}));

function fakeClient() {
  return {
    from(table: string) {
      const b: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "in", "order", "limit", "update", "delete"]) b[m] = () => b;
      b.insert = (row: Record<string, unknown>) => {
        if (table === "applications") h.inserted = row;
        return b;
      };
      const terminal = async () => {
        if (table === "leads")
          return {
            data: {
              id: "lead-1", assigned_to: "user-1", branch_id: null, lead_type: "prospect",
              pre_app_fee_status: h.feeEntered ? "claimed" : null,
            },
            error: null,
          };
        if (table === "consent_templates") return { data: { is_active: h.consentActive }, error: null };
        if (table === "lead_consents") return { data: h.consentSigned ? { id: "c1" } : null, error: null };
        if (table === "application_stages") return { data: { id: "stage-sent", slug: "sent" }, error: null };
        if (table === "applications") return { data: h.inserted ? { id: "app-new", ...h.inserted } : null, error: null };
        return { data: null, error: null };
      };
      b.maybeSingle = terminal;
      b.single = terminal;
      b.then = (resolve: (v: unknown) => unknown) => resolve({ data: null, error: null });
      return b;
    },
  };
}
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: async () => fakeClient() }));
vi.mock("@/lib/supabase/scoped", () => ({ scopedClient: async () => fakeClient() }));

import { POST } from "./route";

const callPost = (req: NextRequest) => POST(req, { params: Promise.resolve({ id: "lead-1" }) });

function post(body: Record<string, unknown>) {
  return new Request("http://localhost/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ university_name: "Uni", program_name: "Prog", ...body }),
  }) as unknown as NextRequest;
}

const ROLES = ["owner", "admin", "branch_manager", "counselor", "viewer"] as const;
const GATES = [
  { name: "consent", code: "CONSENT_REQUIRED", label: "signed consent", fail: () => { h.consentSigned = false; } },
  { name: "profile", code: "PROFILE_INCOMPLETE", label: "complete profile", fail: () => { h.profileComplete = false; } },
  { name: "fee", code: "FEE_REQUIRED", label: "processing fee", fail: () => { h.feeEntered = false; } },
] as const;

beforeEach(() => {
  h.role = "owner";
  h.consentActive = true;
  h.consentSigned = true;
  h.profileComplete = true;
  h.feeEntered = true;
  h.inserted = null;
  h.noteMock.mockReset();
  h.noteMock.mockResolvedValue({ kind: "ok", note: { id: "n1" } });
  h.loggerError.mockReset();
});

describe("POST /api/v1/leads/[id]/applications — owner bypass of the application-create gates (EDGEX-183)", () => {
  for (const role of ROLES) {
    for (const gate of GATES) {
      if (role === "owner") {
        it(`owner is NOT blocked by the ${gate.name} gate, and one audit note records it`, async () => {
          h.role = role;
          gate.fail();
          const res = await callPost(post({}));
          expect(res.status).toBe(201);
          expect(h.inserted).not.toBeNull();
          expect(h.noteMock).toHaveBeenCalledTimes(1);
          const [, leadId, input] = h.noteMock.mock.calls[0] as [unknown, string, { content: string }];
          expect(leadId).toBe("lead-1");
          expect(input.content).toBe(`Application created by boss@example.com without ${gate.label}`);
        });
      } else {
        it(`${role} is still blocked by the ${gate.name} gate (${gate.code}) — no application, no note`, async () => {
          h.role = role;
          gate.fail();
          const res = await callPost(post({}));
          expect(res.status).toBe(409);
          expect((await res.json()).error.code).toBe(gate.code);
          expect(h.inserted).toBeNull();
          expect(h.noteMock).not.toHaveBeenCalled();
        });
      }
    }
  }

  it("owner skipping all three lists every skipped check in ONE note", async () => {
    h.role = "owner";
    for (const g of GATES) g.fail();
    const res = await callPost(post({}));
    expect(res.status).toBe(201);
    expect(h.noteMock).toHaveBeenCalledTimes(1);
    const input = h.noteMock.mock.calls[0][2] as { content: string };
    expect(input.content).toBe("Application created by boss@example.com without signed consent / complete profile / processing fee");
  });

  for (const role of ROLES) {
    it(`${role} creating with every check satisfied writes no note`, async () => {
      h.role = role;
      const res = await callPost(post({}));
      expect(res.status).toBe(201);
      expect(h.noteMock).not.toHaveBeenCalled();
    });
  }

  it("owner: consent unsigned but the tenant has NO active consent template is not a bypass — no note", async () => {
    h.role = "owner";
    h.consentActive = false;
    h.consentSigned = false;
    const res = await callPost(post({}));
    expect(res.status).toBe(201);
    expect(h.noteMock).not.toHaveBeenCalled();
  });

  it("a failing audit note never fails the application create (logged)", async () => {
    h.role = "owner";
    h.feeEntered = false;
    h.noteMock.mockRejectedValue(new Error("boom"));
    const res = await callPost(post({}));
    expect(res.status).toBe(201);
    expect(h.loggerError).toHaveBeenCalled();
  });

  it("a note that comes back not-ok never fails the create either (logged)", async () => {
    h.role = "owner";
    h.feeEntered = false;
    h.noteMock.mockResolvedValue({ kind: "db_error", error: new Error("x") });
    const res = await callPost(post({}));
    expect(res.status).toBe(201);
    expect(h.loggerError).toHaveBeenCalled();
  });
});
