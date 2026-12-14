import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

// EDGEX-270: the server gate on every stage move. A forward move needs what the stages up to the target ask for (checked on the
// stored row merged with this request's own changes): 422 and NOTHING written when something is missing. Back / ended moves are
// never checked; an owner skips the check and it is noted on the lead (EDGEX-183).

const state = vi.hoisted(() => ({ role: "admin", app: {} as Record<string, unknown>, stages: [] as Record<string, unknown>[] }));
const noteMock = vi.hoisted(() => vi.fn(async () => {}));

vi.mock("@/lib/api/auth", () => ({
  authenticateRequest: vi.fn(async () => ({ userId: "user-1", email: "o@x.com", tenantId: "tenant-1", role: state.role, industryId: "education_consultancy", permissions: { baseTier: state.role } })),
}));
vi.mock("@/industries/_loader", () => ({ getFeatureAccess: () => true }));
vi.mock("@/lib/api/audit", () => ({ createAuditLog: vi.fn(), emitEvent: vi.fn() }));
vi.mock("@/lib/api/applications", () => ({
  getApplicationWithAccess: vi.fn(async () => ({
    allowed: true,
    application: { id: "app-1", lead_id: "lead-1", pipeline_id: "pipe-a", notes: null, assigned_to: null, offer_type: null, applied_date: null, ...state.app },
    parentLead: { id: "lead-1", branch_id: null, assigned_to: null },
    membership: [],
    viaCollaborator: false,
  })),
  canManageApplicationForLead: () => true,
}));
vi.mock("@/lib/leads/applications-readiness", async (orig) => ({ ...(await orig<typeof import("@/lib/leads/applications-readiness")>()), recordOwnerGateBypass: noteMock }));
vi.mock("@/lib/applications/applied-date", () => ({ tenantToday: async () => "2026-12-14" }));
vi.mock("@/lib/logger", () => ({ createRequestLogger: () => ({ info() {}, error() {}, warn() {} }) }));

const mk = (id: string, slug: string, name: string, position: number, terminal_type: string | null = null) => ({ id, slug, name, position, terminal_type, is_terminal: terminal_type != null, pipeline_id: "pipe-a" });
const STAGES = [
  mk("st-need", "need_to_start", "Need to Start", 0), mk("st-short", "shortlisted", "Shortlisted", 1), mk("st-docs", "documents_pending", "Documents Pending", 2),
  mk("st-applied", "applied", "Applied", 3), mk("st-cond", "conditional_offer", "Conditional Offer", 4), mk("st-rej", "rejected", "Rejected", 9, "lost"),
];

let written: Record<string, unknown> | null = null;
vi.mock("@/lib/supabase/scoped", () => ({
  scopedClient: vi.fn(async () => ({
    from(table: string) {
      if (table === "application_stages") {
        return { select: () => ({ eq: (col: string, val: string) => (col === "id"
          ? { maybeSingle: async () => ({ data: state.stages.find((s) => s.id === val) ?? null }) }
          : { then: (r: (v: unknown) => unknown) => r({ data: state.stages.filter((s) => s.pipeline_id === val) }) }) }) };
      }
      if (table === "applications") {
        return { update: (patch: Record<string, unknown>) => { written = patch; return { eq: () => ({ select: () => ({ single: async () => ({ data: { id: "app-1", ...patch }, error: null }) }) }) }; } };
      }
      throw new Error(`unexpected table: ${table}`);
    },
  })),
}));

const req = (body: unknown) => ({ json: async () => body }) as unknown as NextRequest;
async function patch(body: Record<string, unknown>) {
  written = null;
  const { PATCH } = await import("./route");
  const res = await PATCH(req(body), { params: Promise.resolve({ id: "app-1" }) });
  return { res, json: await res.json().catch(() => null) as { error?: { code: string; message: string; details?: { missing: { field: string }[] } } } | null };
}

beforeEach(() => {
  state.role = "admin"; state.stages = STAGES; state.app = { stage_id: "st-docs" }; noteMock.mockClear();
});

describe("PATCH stage — still needed before moving forward (EDGEX-270)", () => {
  it("blocked: 422 with the message and the list, and nothing is written", async () => {
    const { res, json } = await patch({ stage_id: "st-applied" });
    expect(res.status).toBe(422);
    expect(json?.error?.code).toBe("STAGE_REQUIREMENTS");
    expect(json?.error?.message).toBe("Still needed before Applied: Application fee paid");
    expect(json?.error?.details?.missing.map((m) => m.field)).toEqual(["application_fee_paid"]);
    expect(written).toBeNull();
  });

  it("a jump ahead adds the skipped stages' items", async () => {
    const { json } = await patch({ stage_id: "st-cond" });
    expect(json?.error?.details?.missing.map((m) => m.field)).toEqual(["application_fee_paid", "offer_letter_url"]);
  });

  it("passes when the application already has what is needed", async () => {
    state.app = { stage_id: "st-docs", application_fee_paid: true };
    const { res } = await patch({ stage_id: "st-applied" });
    expect(res.status).toBe(200);
    expect(written).toMatchObject({ stage_id: "st-applied" });
  });

  it("fill and move in ONE request passes (the request's own change counts)", async () => {
    const { res } = await patch({ stage_id: "st-applied", application_fee_paid: true });
    expect(res.status).toBe(200);
    expect(written).toMatchObject({ stage_id: "st-applied", application_fee_paid: true });
  });

  it("moving back is never blocked", async () => {
    state.app = { stage_id: "st-applied" };
    const { res } = await patch({ stage_id: "st-short" });
    expect(res.status).toBe(200);
  });

  it("an ended (lost) stage is never blocked", async () => {
    const { res } = await patch({ stage_id: "st-rej" });
    expect(res.status).toBe(200);
  });

  it("a PATCH with no stage change is not checked", async () => {
    const { res } = await patch({ notes: "hi" });
    expect(res.status).toBe(200);
  });

  it("an owner skips the check, and what was skipped is noted on the lead", async () => {
    state.role = "owner";
    const { res } = await patch({ stage_id: "st-applied" });
    expect(res.status).toBe(200);
    expect(written).toMatchObject({ stage_id: "st-applied" });
    expect(noteMock).toHaveBeenCalledWith(expect.anything(), "lead-1", ["Application fee paid"], expect.any(String), "moved forward");
  });

  it("an owner moving with nothing missing has nothing to note (the helper skips an empty list)", async () => {
    state.role = "owner";
    state.app = { stage_id: "st-docs", application_fee_paid: true };
    await patch({ stage_id: "st-applied" });
    expect(noteMock).toHaveBeenCalledWith(expect.anything(), "lead-1", [], expect.any(String), "moved forward");
  });
});
