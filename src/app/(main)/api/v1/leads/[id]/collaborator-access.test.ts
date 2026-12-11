import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";

// EDGEX-246: a counselor who is only a COLLABORATOR on a lead (not its assignee, another branch)
// can load every read tab on it — the same rule as the lead page (the REAL canViewLead runs here) —
// while assignee-only writes stay closed to them. No DB: one in-memory fake answers every client.

const state = vi.hoisted(() => ({
  collaborator: true,
  failTable: null as string | null,
  auth: null as Record<string, unknown> | null,
}));

const LEAD = { id: "lead-1", assigned_to: "assignee", branch_id: "brt", pipeline_id: "p1", list_id: null, tags: [], converted_at: null };
const TABLES: Record<string, () => Record<string, unknown>[]> = {
  leads: () => [LEAD],
  lead_branches: () => [],
  lead_collaborators: () => (state.collaborator ? [{ lead_id: "lead-1", user_id: "me" }] : []),
  tenant_users: () => [
    { user_id: "me", branch_id: "ktm" },
    { user_id: "ktm-colleague", branch_id: "ktm" },
    { user_id: "assignee", branch_id: "brt" },
  ],
  lead_submissions: () => [{ id: "sub-1", lead_id: "lead-1", data: {} }],
  lead_checklists: () => [{ id: "chk-1", lead_id: "lead-1", title: "Passport" }],
  consent_templates: () => [],
  lead_consents: () => [],
  lead_activities: () => [{ id: "act-1", user_id: "assignee" }],
};

function chain(table: string) {
  const rows = () => (TABLES[table] ?? (() => []))();
  const c: Record<string, unknown> = {};
  for (const m of ["select", "eq", "is", "in", "order", "limit", "neq", "delete"]) c[m] = () => c;
  c.single = async () => ({ data: rows()[0] ?? null, error: rows()[0] ? null : { message: "none" } });
  c.maybeSingle = async () => ({ data: rows()[0] ?? null, error: null });
  c.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve(state.failTable === table ? { data: null, error: { message: "boom" } } : { data: rows(), error: null }).then(resolve);
  return c;
}
const client = {
  from: chain,
  fromGlobal: chain,
  raw: () => client,
  auth: {
    admin: {
      listUsers: async () => ({
        data: { users: ["me", "ktm-colleague", "assignee"].map((id) => ({ id, email: `${id}@x.test`, user_metadata: { name: id } })) },
      }),
    },
  },
};

vi.mock("@/lib/api/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/auth")>()),
  authenticateRequest: vi.fn(async () => state.auth),
}));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: async () => client }));
vi.mock("@/lib/supabase/scoped", () => ({ scopedClient: async () => client }));
vi.mock("@/industries/_loader", () => ({ getFeatureAccess: () => true }));
vi.mock("@/lib/leads/profile-completeness", () => ({
  checkLeadProfileCompleteness: async () => ({ complete: true, missing: [], total: 1, filled: 1 }),
}));
vi.mock("@/lib/api/audit", () => ({ createAuditLog: vi.fn(), emitEvent: vi.fn() }));
vi.mock("@/lib/logger", () => ({ createRequestLogger: () => ({ info() {}, error() {}, warn() {} }) }));

// Own-scope counselor in the KTM branch; the lead is BRT's and assigned to someone else.
const counselor = () => ({
  userId: "me", email: "me@x.test", tenantId: "t-1", role: "staff", industryId: "education_consultancy",
  positionSlug: null, branchId: "ktm", branchMemberIds: ["me", "ktm-colleague"],
  permissions: { baseTier: "member", leadScope: "own", pipelineAccess: "all", canEditLeads: true, sharedPoolListIds: new Set() },
});

const req = (body?: unknown) =>
  ({ json: async () => body, headers: new Headers(), nextUrl: new URL("http://x/") }) as unknown as NextRequest;
const p = <T extends object>(extra: T) => ({ params: Promise.resolve({ id: "lead-1", ...extra }) });

const READS = {
  "mentionable-users": async () => (await import("./mentionable-users/route")).GET(req(), p({})),
  "submissions/[submissionId]": async () => (await import("./submissions/[submissionId]/route")).GET(req(), p({ submissionId: "sub-1" })),
  "profile-completeness": async () => (await import("./profile-completeness/route")).GET(req(), p({})),
  "checklists GET": async () => (await import("./checklists/route")).GET(req(), p({})),
  "consent GET": async () => (await import("./consent/route")).GET(req(), p({})),
};

beforeEach(() => {
  state.collaborator = true;
  state.failTable = null;
  state.auth = counselor();
});

describe("collaborator (not assignee, other branch) — reads open like the lead page", () => {
  it.each(Object.keys(READS))("%s → 200", async (name) => {
    expect((await READS[name as keyof typeof READS]()).status).toBe(200);
  });

  it("the @ list offers the other-branch assignee and the counselor's own branch, never themselves", async () => {
    const res = await READS["mentionable-users"]();
    const ids = ((await res.json()).data as { user_id: string }[]).map((u) => u.user_id).sort();
    expect(ids).toEqual(["assignee", "ktm-colleague"]);
  });

  it("if the people lookup fails → 503 (so the Notes box says \"Couldn't load\", not \"No one to mention\")", async () => {
    state.failTable = "tenant_users";
    expect((await READS["mentionable-users"]()).status).toBe(503);
  });
});

describe("stranger (own-scope, not assignee, not collaborator) — nothing revealed", () => {
  it.each(Object.keys(READS))("%s → 404", async (name) => {
    state.collaborator = false;
    expect((await READS[name as keyof typeof READS]()).status).toBe(404);
  });
});

describe("collaborator — assignee-only writes unchanged", () => {
  it("convert → 403", async () => {
    const { POST } = await import("./convert/route");
    expect((await POST(req({ account_id: "acc-1" }), p({}))).status).toBe(403);
  });

  it("activity DELETE → 404", async () => {
    const { DELETE } = await import("./activities/[activityId]/route");
    expect((await DELETE(req(), p({ activityId: "act-1" }))).status).toBe(404);
  });
});
