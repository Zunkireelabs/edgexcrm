import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

// Wiring test for the application create route: the stage/pipeline decision comes from the shared
// alignStageToCountryPipeline() (mocked here — its own cases live in pipeline-resolution.test.ts), and
// the route must save exactly what it returns: stage_id, status (stage slug) and pipeline_id. A
// client-supplied pipeline_id must never be stored.

const { alignMock, inserted, stageState } = vi.hoisted(() => ({
  alignMock: vi.fn(),
  inserted: { current: null as Record<string, unknown> | null },
  // The application_stages row the fake returns (EDGEX-230: offer stages default offer_type on create).
  stageState: { row: { id: "stage-sent", slug: "sent", name: "Sent" } as Record<string, unknown> },
}));

vi.mock("@/lib/api/auth", () => ({
  authenticateRequest: vi.fn(async () => ({
    userId: "user-1",
    tenantId: "tenant-1",
    role: "admin",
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
vi.mock("@/lib/leads/profile-completeness", () => ({ checkLeadProfileCompleteness: async () => ({ complete: true, missing: [] }) }));
// Fee gate: toggled per test (default = fee entered so the wiring tests stay focused on stage/pipeline).
const feeState = vi.hoisted(() => ({ entered: true }));
vi.mock("@/lib/leads/applications-readiness", () => ({
  checkProcessingFeeEntered: async () => feeState.entered,
  // EDGEX-183 owner bypass — the real helper's behaviour is covered in route.owner-bypass.test.ts; here admin is the caller.
  ownerBypassesApplicationGates: (a: { role?: string }) => a.role === "owner",
  OWNER_BYPASS_LABELS: { consent: "signed consent", profile: "complete profile", fee: "processing fee" },
  recordOwnerGateBypass: async () => {},
}));
vi.mock("@/lib/leads/touch-updated-at", () => ({ touchLeadUpdatedAt: async () => {} }));
vi.mock("@/lib/api/audit", () => ({ createAuditLog: async () => {}, emitEvent: async () => {} }));
vi.mock("@/lib/logger", () => ({ createRequestLogger: () => ({ info() {}, error() {}, warn() {} }) }));
vi.mock("@/lib/applications/pipeline-resolution", () => ({ alignStageToCountryPipeline: alignMock }));

// Chainable fake: every filter returns the builder, awaiting it resolves, terminals resolve per table.
function fakeClient() {
  return {
    from(table: string) {
      const b: Record<string, unknown> = {};
      for (const m of ["select", "eq", "is", "in", "order", "limit", "update", "delete"]) b[m] = () => b;
      b.insert = (row: Record<string, unknown>) => {
        if (table === "applications") inserted.current = row;
        return b;
      };
      const terminal = async () => {
        if (table === "leads") return { data: { id: "lead-1", assigned_to: "user-1", branch_id: null, lead_type: "prospect" }, error: null };
        if (table === "application_stages") return { data: stageState.row, error: null };
        if (table === "applications") return { data: inserted.current ? { id: "app-new", ...inserted.current } : null, error: null };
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

// EDGEX-233: the rule itself is unit-tested in applied-date.test.ts; here only the wiring into the insert.
const appliedMock = vi.hoisted(() => ({ forNew: vi.fn() }));
vi.mock("@/lib/applications/applied-date", () => ({ appliedDateForNewApplication: appliedMock.forNew, tenantToday: async () => "2026-12-09" }));
import { POST } from "./route";

function post(body: Record<string, unknown>) {
  return new Request("http://localhost/api", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ university_name: "Uni", program_name: "Prog", ...body }),
  }) as unknown as NextRequest;
}

beforeEach(() => {
  feeState.entered = true;
  inserted.current = null;
  stageState.row = { id: "stage-sent", slug: "sent", name: "Sent" };
  alignMock.mockReset();
  appliedMock.forNew.mockReset();
  appliedMock.forNew.mockResolvedValue(undefined);
});

describe("POST /api/v1/applications — stage + pipeline wiring", () => {
  it("saves the stage, status and pipeline the shared helper resolved", async () => {
    alignMock.mockResolvedValue({ stageId: "entry-uk", stageSlug: "uk-shortlisted", pipelineId: "pipe-uk" });
    const res = await POST(post({ lead_id: "lead-1", countries: ["UK"], stage_id: "stage-from-another-pipeline" }));
    expect(res.status).toBe(201);
    expect(alignMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ tenantId: "tenant-1", countries: ["UK"], stageId: "stage-from-another-pipeline" }),
    );
    expect(inserted.current).toMatchObject({ stage_id: "entry-uk", status: "uk-shortlisted", pipeline_id: "pipe-uk" });
  });

  it("EDGEX-241: the pipeline is picked from the CLEANED countries (flags and lists stripped), the same list that is stored", async () => {
    alignMock.mockResolvedValue({ stageId: "entry-uk", stageSlug: "uk-shortlisted", pipelineId: "pipe-uk" });
    const res = await POST(post({ lead_id: "lead-1", countries: ["🇬🇧 UK, 🇮🇳 India"] }));
    expect(res.status).toBe(201);
    const args = alignMock.mock.calls[0][2];
    expect(args.countries).toEqual(["UK", "India"]); // the same pipeline a plain "UK" first country gets
    expect(inserted.current).toMatchObject({ countries: ["UK", "India"], pipeline_id: "pipe-uk" });
  });

  it("never stores a client-supplied pipeline_id", async () => {
    alignMock.mockResolvedValue({ stageId: "entry-uk", stageSlug: "uk-shortlisted", pipelineId: "pipe-uk" });
    await POST(post({ lead_id: "lead-1", countries: ["UK"], pipeline_id: "pipe-evil" }));
    expect(inserted.current?.pipeline_id).toBe("pipe-uk");
  });

  it("leaves pipeline_id out when no pipeline resolves (stage unchanged)", async () => {
    alignMock.mockResolvedValue({ stageId: "stage-sent", stageSlug: "sent", pipelineId: null });
    const res = await POST(post({ lead_id: "lead-1" }));
    expect(res.status).toBe(201);
    expect(inserted.current).toMatchObject({ stage_id: "stage-sent", status: "sent" });
    expect(inserted.current).not.toHaveProperty("pipeline_id");
  });
  it("blocks creation with FEE_REQUIRED when no processing fee is entered", async () => {
    feeState.entered = false;
    const res = await POST(post({ lead_id: "lead-1" }));
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("FEE_REQUIRED");
    expect(inserted.current).toBeNull();
  });
});

describe("EDGEX-230: a new application created into an offer stage defaults its offer type", () => {
  const into = (slug: string, name: string) => {
    stageState.row = { id: "stage-x", slug, name };
    alignMock.mockResolvedValue({ stageId: "stage-x", stageSlug: slug, pipelineId: null });
  };

  it("Conditional Offer stage -> offer_type conditional", async () => {
    into("conditional_offer", "Conditional Offer");
    await POST(post({ lead_id: "lead-1", stage_id: "stage-x" }));
    expect(inserted.current).toMatchObject({ offer_type: "conditional" });
  });

  it("Unconditional Offer stage -> offer_type unconditional", async () => {
    into("unconditional_offer", "Unconditional Offer");
    await POST(post({ lead_id: "lead-1", stage_id: "stage-x" }));
    expect(inserted.current).toMatchObject({ offer_type: "unconditional" });
  });

  it("a renamed slug is still recognised by the stage name", async () => {
    into("offer-1", "Conditional Offer");
    await POST(post({ lead_id: "lead-1", stage_id: "stage-x" }));
    expect(inserted.current).toMatchObject({ offer_type: "conditional" });
  });

  it("an explicit offer_type wins over the stage", async () => {
    into("conditional_offer", "Conditional Offer");
    await POST(post({ lead_id: "lead-1", stage_id: "stage-x", offer_type: "unconditional" }));
    expect(inserted.current).toMatchObject({ offer_type: "unconditional" });
  });

  it("an explicit null is respected (no default)", async () => {
    into("conditional_offer", "Conditional Offer");
    await POST(post({ lead_id: "lead-1", stage_id: "stage-x", offer_type: null }));
    expect(inserted.current).not.toHaveProperty("offer_type");
  });

  it("a stage that is not an offer stage leaves offer_type out", async () => {
    into("applied", "Applied");
    await POST(post({ lead_id: "lead-1", stage_id: "stage-x" }));
    expect(inserted.current).not.toHaveProperty("offer_type");
  });
});

describe("EDGEX-233: a new application created at/after the submit stage gets today as its Applied date", () => {
  beforeEach(() => alignMock.mockResolvedValue({ stageId: "stage-x", stageSlug: "x", pipelineId: null }));
  it("the date the rule returns is inserted", async () => {
    appliedMock.forNew.mockResolvedValue("2026-12-09");
    await POST(post({ lead_id: "lead-1", stage_id: "stage-x" }));
    expect(appliedMock.forNew).toHaveBeenCalled();
    expect(inserted.current).toMatchObject({ applied_date: "2026-12-09" });
  });
  it("no date from the rule (before the submit stage / terminal / none) leaves applied_date out", async () => {
    await POST(post({ lead_id: "lead-1", stage_id: "stage-x" }));
    expect(inserted.current).not.toHaveProperty("applied_date");
  });
  it("an applied_date sent by the caller wins and the rule is not consulted", async () => {
    appliedMock.forNew.mockResolvedValue("2026-12-09");
    await POST(post({ lead_id: "lead-1", stage_id: "stage-x", applied_date: "2026-01-02" }));
    expect(inserted.current).toMatchObject({ applied_date: "2026-01-02" });
    expect(appliedMock.forNew).not.toHaveBeenCalled();
  });
});
