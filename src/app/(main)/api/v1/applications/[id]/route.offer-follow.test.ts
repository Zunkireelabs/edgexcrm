import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

// EDGEX-230: offer_type follows stage moves on the server, so the tag can't contradict the column.
// Offer stage -> that kind; a stage before the offers -> cleared; later / finished / no offer stages -> unchanged;
// an explicit offer_type in the body always wins. The move writes ONE stage_changed audit row that carries the
// offer change (changes.offer_follow), and no separate "Updated offer type" row.

const createAuditLogMock = vi.fn();
const emitEventMock = vi.fn();
const state = vi.hoisted(() => ({ existingOffer: null as string | null, stages: [] as Record<string, unknown>[] }));

vi.mock("@/lib/api/auth", () => ({
  authenticateRequest: vi.fn(async () => ({ userId: "user-1", tenantId: "tenant-1", role: "admin", industryId: "education_consultancy", permissions: { baseTier: "admin" } })),
}));
vi.mock("@/industries/_loader", () => ({ getFeatureAccess: () => true }));
vi.mock("@/lib/api/audit", () => ({ createAuditLog: createAuditLogMock, emitEvent: emitEventMock }));
vi.mock("@/lib/api/applications", () => ({
  getApplicationWithAccess: vi.fn(async () => ({
    allowed: true,
    application: { id: "app-1", lead_id: "lead-1", stage_id: "st-short", pipeline_id: "pipe-a", status: "shortlisted", notes: null, assigned_to: null, offer_type: state.existingOffer },
    parentLead: { id: "lead-1", branch_id: null, assigned_to: null },
    membership: [],
    viaCollaborator: false,
  })),
  canManageApplicationForLead: () => true,
}));
vi.mock("@/lib/logger", () => ({ createRequestLogger: () => ({ info() {}, error() {}, warn() {} }) }));

const mk = (id: string, slug: string, name: string, position: number, terminal_type: string | null = null, pipeline_id = "pipe-a") => ({
  id, slug, name, position, terminal_type, is_terminal: terminal_type != null, pipeline_id,
});
const PIPE_A = [
  mk("st-applied", "applied", "Applied", 1),
  mk("st-short", "shortlisted", "Shortlisted", 2),
  mk("st-cond", "conditional_offer", "Conditional Offer", 3),
  mk("st-uncond", "unconditional_offer", "Unconditional Offer", 4),
  mk("st-deposit", "deposit", "Deposit", 5),
  mk("st-enrolled", "enrolled", "Enrolled", 6, "won"),
  mk("st-rejected", "rejected", "Rejected", 7, "lost"),
];
const PIPE_B = [mk("b-new", "new", "New", 1, null, "pipe-b"), mk("b-visa", "visa", "Visa", 2, null, "pipe-b")];

let written: Record<string, unknown> | null = null;
function fakeDb() {
  return {
    from(table: string) {
      if (table === "application_stages") {
        return {
          select: () => ({
            // single stage read: .eq("id", ...).maybeSingle()
            eq: (col: string, val: string) => {
              const all = state.stages;
              if (col === "id") return { maybeSingle: async () => ({ data: all.find((s) => s.id === val) ?? null }) };
              // pipeline peers read: awaited directly
              return { then: (r: (v: unknown) => unknown) => r({ data: all.filter((s) => s.pipeline_id === val) }) };
            },
          }),
        };
      }
      if (table === "applications") {
        return {
          update: (patch: Record<string, unknown>) => {
            written = patch;
            return { eq: () => ({ select: () => ({ single: async () => ({ data: { id: "app-1", ...patch }, error: null }) }) }) };
          },
        };
      }
      throw new Error(`unexpected table: ${table}`);
    },
  };
}
vi.mock("@/lib/supabase/scoped", () => ({ scopedClient: vi.fn(async () => fakeDb()) }));

const req = (body: unknown) => ({ json: async () => body }) as unknown as NextRequest;
const params = Promise.resolve({ id: "app-1" });

async function move(toStageId: string, from: string | null, extra: Record<string, unknown> = {}) {
  state.existingOffer = from;
  written = null;
  createAuditLogMock.mockReset();
  emitEventMock.mockReset();
  const { PATCH } = await import("./route");
  const res = await PATCH(req({ stage_id: toStageId, ...extra }), { params });
  return { res, patch: written as Record<string, unknown> | null };
}
const auditActions = () => createAuditLogMock.mock.calls.map((c) => (c[0] as { action: string }).action);

beforeEach(() => {
  state.stages = [...PIPE_A, ...PIPE_B];
});

describe("PATCH /api/v1/applications/[id] — offer_type follows the stage (EDGEX-230)", () => {
  it("a move to Conditional Offer sets offer_type conditional", async () => {
    const { patch } = await move("st-cond", null);
    expect(patch).toMatchObject({ stage_id: "st-cond", offer_type: "conditional" });
  });

  it("a move to Unconditional Offer sets offer_type unconditional (replacing conditional)", async () => {
    const { patch } = await move("st-uncond", "conditional");
    expect(patch).toMatchObject({ offer_type: "unconditional" });
  });

  it("a move back to Applied clears offer_type", async () => {
    const { patch } = await move("st-applied", "conditional");
    expect(patch).toMatchObject({ stage_id: "st-applied", offer_type: null });
  });

  it("a move to a later stage keeps offer_type (patch has no offer_type)", async () => {
    const { patch } = await move("st-deposit", "conditional");
    expect(patch).toMatchObject({ stage_id: "st-deposit" });
    expect(patch).not.toHaveProperty("offer_type");
  });

  it("a move to a terminal stage keeps offer_type", async () => {
    for (const id of ["st-enrolled", "st-rejected"]) {
      const { patch } = await move(id, "conditional");
      expect(patch).not.toHaveProperty("offer_type");
    }
  });

  it("an explicit offer_type in the body wins over the stage", async () => {
    const { patch } = await move("st-cond", null, { offer_type: "unconditional" });
    expect(patch).toMatchObject({ offer_type: "unconditional" });
    const { patch: p2 } = await move("st-applied", "conditional", { offer_type: "conditional" });
    expect(p2).toMatchObject({ offer_type: "conditional" });
  });

  it("a pipeline with no offer stages is left untouched", async () => {
    const { patch } = await move("b-new", "conditional");
    expect(patch).toMatchObject({ stage_id: "b-new" });
    expect(patch).not.toHaveProperty("offer_type");
  });

  it("an unchanged offer type is not rewritten (already conditional, moves to Conditional Offer)", async () => {
    const { patch } = await move("st-cond", "conditional");
    expect(patch).not.toHaveProperty("offer_type");
  });

  it("the move writes ONE stage_changed row that carries the offer change; no separate 'Updated offer type' row", async () => {
    await move("st-applied", "conditional");
    expect(auditActions()).toEqual(["application.stage_changed"]);
    const row = createAuditLogMock.mock.calls[0][0] as { changes: Record<string, { old: unknown; new: unknown }> };
    expect(row.changes.offer_follow).toEqual({ old: "conditional", new: null });
    expect(row.changes.patch.new).toMatchObject({ offer_type: null });
  });

  it("an explicit offer_type sent with the move is a normal edit: its own application.updated row, no offer_follow", async () => {
    await move("st-cond", null, { offer_type: "unconditional" });
    expect(auditActions().sort()).toEqual(["application.stage_changed", "application.updated"]);
    const stageRow = createAuditLogMock.mock.calls.find((c) => (c[0] as { action: string }).action === "application.stage_changed")![0] as { changes: Record<string, unknown> };
    expect(stageRow.changes).not.toHaveProperty("offer_follow");
  });

  it("a plain field edit with no stage change never reads stages or touches offer_type", async () => {
    state.existingOffer = "conditional";
    written = null;
    const { PATCH } = await import("./route");
    await PATCH(req({ notes: "hi" }), { params });
    expect(written).not.toHaveProperty("offer_type");
  });
});
