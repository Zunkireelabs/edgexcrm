import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";
import { createFakeSupabase, type FakeSupabase } from "@/industries/education-consultancy/features/application-tracking/lib/__test__/fake-postgrest";

// EDGEX-216: GET /api/v1/applications/by-leads. Access must be exactly the Applications page's (own / branch / all),
// never another tenant's rows, and a failed scope read must not look like "no applications".

const state = vi.hoisted(() => ({ auth: null as unknown, db: null as unknown, access: true, rpcFail: false }));
vi.mock("@/lib/api/auth", () => ({ authenticateRequest: async () => state.auth }));
vi.mock("@/industries/_loader", () => ({ getFeatureAccess: () => state.access }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: async () => state.db, createClient: async () => state.db }));
vi.mock("@/lib/leads/visibility-query", () => ({
  visibleLeadsBase: (c: { user: FakeSupabase }) => {
    if (state.rpcFail) {
      const failing = { select: () => failing, is: () => failing, order: () => failing, range: () => Promise.resolve({ data: null, error: { message: "boom" } }) };
      return failing;
    }
    return c.user.from("visible_leads").select();
  },
}));
const logged = vi.hoisted(() => ({ errors: [] as unknown[][] }));
vi.mock("@/lib/logger", () => ({ createRequestLogger: () => ({ info() {}, warn() {}, error: (...a: unknown[]) => logged.errors.push(a) }) }));

import { GET } from "./route";

const u = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const T = "tenant-1";
const ME = u(1), B1A = u(2), OUT = u(4), MANAGER = u(5), ADMIN = u(6);
const L = { mine: u(101), collab: u(102), branch: u(103), other: u(104), empty: u(105), deleted: u(106), otherTenant: u(107) };
const P = u(200), S1 = u(201), S2 = u(202);

const app = (id: string, lead: string, extra: Record<string, unknown> = {}) => ({
  id, tenant_id: T, lead_id: lead, university_name: "Monash University", program_name: "MBA", intake_term: null, intake_start_date: null, position: null,
  stage_id: S1, deleted_at: null, created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z", stage_changed_at: "2026-01-01T00:00:00.000Z",
  countries: ["UK"], assigned_to: null, application_stages: { name: "Applied", color: "#123456", terminal_type: null },
  leads: { id: lead, deleted_at: null, assigned_to: ME }, ...extra,
});
const ownerOf: Record<string, string> = { [L.mine]: ME, [L.collab]: OUT, [L.branch]: B1A, [L.other]: OUT, [L.empty]: ME, [L.deleted]: ME };
const withLead = (a: ReturnType<typeof app>, deleted = false) => ({ ...a, leads: { id: a.lead_id, deleted_at: deleted ? "2026-02-01" : null, assigned_to: ownerOf[a.lead_id] ?? null } });

function seed() {
  return createFakeSupabase({
    applications: [
      withLead(app("a-mine-2", L.mine, { university_name: "Harvard", created_at: "2026-03-01T00:00:00.000Z", intake_start_date: "2027-02-01" })),
      withLead(app("a-mine-1", L.mine, { created_at: "2026-02-01T00:00:00.000Z", intake_term: "Fall 2026" })),
      withLead(app("a-collab", L.collab)),
      withLead(app("a-branch", L.branch)),
      withLead(app("a-other", L.other)),
      withLead(app("a-gone", L.mine, { deleted_at: "2026-02-02T00:00:00.000Z" })),
      withLead(app("a-deadlead", L.deleted), true),
      { ...withLead(app("a-foreign", L.otherTenant)), tenant_id: "tenant-2" },
    ] as never,
    visible_leads: [{ id: L.mine, deleted_at: null }, { id: L.collab, deleted_at: null }, { id: L.empty, deleted_at: null }],
    tenant_users: [
      { tenant_id: T, branch_id: "b1", user_id: B1A },
      { tenant_id: T, branch_id: "b1", user_id: MANAGER },
      { tenant_id: "tenant-2", branch_id: "x", user_id: OUT },
      { tenant_id: T, branch_id: "b2", user_id: OUT },
    ],
    tenants: [{ id: T, timezone: "UTC" }],
    application_stages: [],
  });
}
const perms = (leadScope: "own" | "team" | "all", baseTier: "owner" | "admin" | "member") => ({ baseTier, leadScope, pipelineAccess: "all", canManageApplications: true });
const AUTH = {
  counsellor: { userId: ME, email: "me@x", tenantId: T, role: "staff", industryId: "education_consultancy", positionId: null, positionSlug: null, branchId: null, branchMemberIds: [], permissions: perms("own", "member") },
  manager: { userId: MANAGER, email: "m@x", tenantId: T, role: "staff", industryId: "education_consultancy", positionId: null, positionSlug: null, branchId: "b1", branchMemberIds: [B1A, MANAGER], permissions: perms("team", "member") },
  admin: { userId: ADMIN, email: "a@x", tenantId: T, role: "admin", industryId: "education_consultancy", positionId: null, positionSlug: null, branchId: null, branchMemberIds: [], permissions: perms("all", "admin") },
};

const ALL = Object.values(L).join(",");
const get = (qs: string) => GET(new Request(`http://localhost/api/v1/applications/by-leads${qs}`) as unknown as NextRequest);
const json = async (qs: string) => (await (await get(qs)).json()) as { data?: Record<string, { id: string }[]>; error?: unknown };

beforeEach(() => {
  state.db = seed();
  state.auth = AUTH.admin;
  state.access = true;
  state.rpcFail = false;
  logged.errors = [];
});

describe("GET /api/v1/applications/by-leads — gates and validation", () => {
  it("401 when signed out", async () => {
    state.auth = null;
    expect((await get(`?lead_ids=${L.mine}`)).status).toBe(401);
  });
  it("403 for a tenant without application tracking (non-education)", async () => {
    state.access = false;
    expect((await get(`?lead_ids=${L.mine}`)).status).toBe(403);
  });
  it("rejects a non-UUID id and more than 100 ids (422 validation error)", async () => {
    expect((await get(`?lead_ids=${L.mine},not-a-uuid`)).status).toBe(422);
    const many = Array.from({ length: 101 }, (_, i) => u(1000 + i)).join(",");
    expect((await get(`?lead_ids=${many}`)).status).toBe(422);
    const hundred = Array.from({ length: 100 }, (_, i) => u(1000 + i)).join(",");
    expect((await get(`?lead_ids=${hundred}`)).status).toBe(200);
  });
  it("de-duplicates repeated ids and answers {} for nothing asked", async () => {
    const r = await json(`?lead_ids=${L.mine},${L.mine},${L.mine.toUpperCase()}`);
    expect(r.data![L.mine].map((a) => a.id)).toEqual(["a-mine-1", "a-mine-2"]);
    expect(await json("")).toEqual({ data: {} });
  });
});

describe("GET /api/v1/applications/by-leads — what comes back", () => {
  it("groups by lead, in the student page's order, with the minimal fields; leads without applications are absent", async () => {
    const r = await json(`?lead_ids=${L.mine},${L.empty}`);
    expect(Object.keys(r.data!)).toEqual([L.mine]);
    expect(r.data![L.mine]).toEqual([
      { id: "a-mine-1", university_name: "Monash University", program_name: "MBA", intake_term: "Fall 2026", intake_start_date: null, countries: ["UK"], stage: { name: "Applied", color: "#123456", terminal_type: null } },
      { id: "a-mine-2", university_name: "Harvard", program_name: "MBA", intake_term: null, intake_start_date: "2027-02-01", countries: ["UK"], stage: { name: "Applied", color: "#123456", terminal_type: null } },
    ]);
  });
  it("orders like the student page: position ascending (beats created_at), rows without a position last, then oldest, then id", async () => {
    const lead = L.empty;
    state.db = createFakeSupabase({
      applications: [
        withLead(app("p-null-old", lead, { position: null, created_at: "2026-01-01T00:00:00.000Z" })),
        withLead(app("p-1-new", lead, { position: 1, created_at: "2026-05-01T00:00:00.000Z" })),
        withLead(app("p-0-newest", lead, { position: 0, created_at: "2026-06-01T00:00:00.000Z" })),
        withLead(app("p-null-newer", lead, { position: null, created_at: "2026-02-01T00:00:00.000Z" })),
        withLead(app("p-tie-b", lead, { position: 2, created_at: "2026-03-01T00:00:00.000Z" })),
        withLead(app("p-tie-a", lead, { position: 2, created_at: "2026-03-01T00:00:00.000Z" })),
      ] as never,
      visible_leads: [], tenant_users: [], tenants: [{ id: T, timezone: "UTC" }], application_stages: [],
    });
    const r = await json(`?lead_ids=${lead}`);
    expect(r.data![lead].map((a) => a.id)).toEqual(["p-0-newest", "p-1-new", "p-tie-a", "p-tie-b", "p-null-old", "p-null-newer"]);
  });
  it("never counts a deleted application, or an application of a deleted lead", async () => {
    const r = await json(`?lead_ids=${L.mine},${L.deleted}`);
    expect(r.data![L.deleted]).toBeUndefined();
    expect(r.data![L.mine].map((a) => a.id)).not.toContain("a-gone");
  });
  it("applies the lead_ids restriction to the query (in lead_id) and only asks for what it needs", async () => {
    await get(`?lead_ids=${L.mine},${L.branch}`);
    const q = (state.db as FakeSupabase).log.filter((l) => l.table === "applications");
    expect(q.length).toBeGreaterThan(0);
    expect(q.every((l) => !l.head)).toBe(true);
    expect(q.every((l) => l.rows <= 3)).toBe(true); // only the 2 leads' applications were read, not the tenant's
  });
});

describe("GET /api/v1/applications/by-leads — same access as the Applications page", () => {
  it("all scope (admin): every asked-for lead of the tenant, never another tenant's rows", async () => {
    const r = await json(`?lead_ids=${ALL}`);
    expect(Object.keys(r.data!).sort()).toEqual([L.mine, L.collab, L.branch, L.other].sort());
    expect(JSON.stringify(r.data)).not.toContain("a-foreign");
  });
  it("own scope (counsellor): own + collaborator-visible leads only — someone else's lead id returns nothing", async () => {
    state.auth = AUTH.counsellor;
    const r = await json(`?lead_ids=${ALL}`);
    expect(Object.keys(r.data!).sort()).toEqual([L.mine, L.collab].sort());
    expect(r.data![L.branch]).toBeUndefined();
    expect(r.data![L.other]).toBeUndefined();
  });
  it("branch scope (manager of b1): only leads assigned to a b1 member", async () => {
    state.auth = AUTH.manager;
    const r = await json(`?lead_ids=${ALL}`);
    expect(Object.keys(r.data!)).toEqual([L.branch]);
  });
  it("fails closed when the own-scope visibility read fails: 500 + logged, never an empty 'none' answer", async () => {
    state.auth = AUTH.counsellor;
    state.rpcFail = true;
    const res = await get(`?lead_ids=${L.mine}`);
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain("a-mine");
    expect(logged.errors.length).toBe(1);
  });
});
