// EDGEX-307: POST /api/v1/leads needs no login, so it must not hand out or be tricked into another student's details.
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

const TENANT = "11111111-1111-4111-8111-111111111111";
const FULL = { id: "lead-1", phone: "9741234276", email: "sita@example.com", is_final: false, assigned_to: "counselor-1" };
const state = {
  dbUsed: false,
  updates: [] as Record<string, unknown>[],
  insertFails: false,
  emailMatch: false,
  /** Lead lookups by creation key, or by email, that still find nothing (the other request has not committed yet). */
  missKey: 0,
};

vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/api/auth", () => ({ authenticateRequest: async () => null, getClientIp: () => "1.1.1.1" }));
vi.mock("@/lib/api/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }), FORM_SUBMIT_LIMIT: {} }));
vi.mock("@/lib/logger", () => ({ createRequestLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }), logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/leads/branch-resolution", () => ({ resolveLeadBranch: async () => null, assignmentBranchTarget: async () => null, branchMoveOnAssignment: () => null, creationBranchForAssignee: async () => null }));
vi.mock("@/lib/leads/pipeline-resolution", () => ({ resolveLeadPipelineAndStage: async () => ({ ok: true, pipelineId: "p", stageId: "s", statusSlug: "new" }) }));
vi.mock("@/lib/leads/dedup", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/leads/dedup")>()),
  resolveLeadIdentity: async () => (state.emailMatch ? { match: "email", existingLead: FULL, phoneMatchLeadIds: [] } : { match: "none", existingLead: null, phoneMatchLeadIds: [] }),
  recordSubmission: async () => "sub-1",
  recordDuplicateSuggestions: vi.fn(async () => {}),
  emitSubmissionAudit: vi.fn(async () => {}),
  resolveFormName: async () => null,
  touchLastActivity: vi.fn(async () => {}),
}));
vi.mock("@/lib/notifications", () => ({
  createNotificationsExcept: vi.fn(async () => {}),
  upsertThreadNotification: vi.fn(async () => {}),
  getTenantAdminRecipients: async () => [],
  NotificationTypes: {},
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({}),
  createServiceClient: async () => ({
    from(table: string) {
      state.dbUsed = true;
      const data = table === "tenants" ? { id: TENANT, industry_id: "it_agency", name: "T" } : table === "leads" ? FULL : table === "tenant_users" ? { user_id: "u" } : null;
      let inserting = false;
      let byKey = false;
      const one = async () => {
        if (table === "leads" && inserting) return state.insertFails ? { data: null, error: { code: "23505" } } : { data: FULL, error: null };
        if (table === "leads" && byKey && state.missKey > 0) return (state.missKey--, { data: null, error: null });
        return { data, error: null };
      };
      const b: Record<string, unknown> = {
        insert: () => ((inserting = true), b),
        eq: (col: string) => ((byKey ||= col === "idempotency_key"), b),
        update: (p: Record<string, unknown>) => (table === "leads" && state.updates.push(p), b),
        single: one,
        maybeSingle: one,
        then: (res: (v: unknown) => unknown) => Promise.resolve({ data, error: null }).then(res),
      };
      for (const m of ["select", "is", "order", "limit", "upsert", "neq", "in"]) b[m] = () => b;
      return b;
    },
  }),
}));

import { POST } from "./route";

const post = async (body: Record<string, unknown>) => {
  const res = await POST({ json: async () => ({ tenant_id: TENANT, ...body }), headers: new Headers() } as unknown as NextRequest);
  return { status: res.status, body: await res.json() };
};

beforeEach(() => Object.assign(state, { dbUsed: false, updates: [], insertFails: false, emailMatch: false, missKey: 0 }));

describe("POST /api/v1/leads guards", () => {
  const chat = "22222222-2222-4222-8222-222222222222";
  it.each([`webchat-${chat}`, ` INBOXCHAT-${chat}:${chat} `, [`webchat-${chat}`]])("refuses the key %s before any lookup", async (key) => {
    expect((await post({ idempotency_key: key })).status).toBe(422);
    expect(state.dbUsed).toBe(false);
  });
  it.each([{ phone: "97•• ••• 276" }, { email: "si•••@example.com" }, { company_email: "[hidden email]" }])("refuses %o", async (body) => {
    expect((await post(body)).status).toBe(422);
    expect(state.dbUsed).toBe(false);
  });
  it("returns only the id for a key that matches an existing lead", async () => {
    const res = await post({ idempotency_key: "sess-1-final" });
    expect(res.body.data).toEqual({ id: "lead-1" });
  });
  const newLead = { first_name: "A", email: "sita@example.com", is_final: true };
  it("returns only the id for an email match", async () => {
    state.emailMatch = true;
    expect(await post(newLead)).toMatchObject({ status: 200, body: { data: { id: "lead-1" } } });
  });
  it("returns only the id when a draft folds into an existing lead", async () => {
    state.emailMatch = true;
    const res = await post({ ...newLead, lead_id: "draft-1", session_id: "sess-1" });
    expect(res.body.data).toEqual({ id: "lead-1" });
  });
  it("returns only the id when the insert loses a race on the key", async () => {
    Object.assign(state, { insertFails: true, missKey: 1 });
    const res = await post({ ...newLead, idempotency_key: "sess-1-final" });
    expect(res.body.data).toEqual({ id: "lead-1" });
  });
  it("returns only the id when the insert loses a race on the email", async () => {
    state.insertFails = true;
    expect(await post(newLead)).toMatchObject({ status: 200, body: { data: { id: "lead-1" } } });
  });
  it("a session update never changes the assignee, and returns only the id", async () => {
    for (const assigned of [undefined, "33333333-3333-4333-8333-333333333333"]) {
      state.updates = [];
      const res = await post({ lead_id: "lead-1", session_id: "sess-1", first_name: "A", assigned_to: assigned });
      expect(res.body.data).toEqual({ id: "lead-1" });
      expect(state.updates.length).toBeGreaterThan(0);
      for (const u of state.updates) expect(u).not.toHaveProperty("assigned_to");
    }
  });
});
