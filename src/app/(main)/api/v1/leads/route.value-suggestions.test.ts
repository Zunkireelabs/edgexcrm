import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/industries/_shared/features/outreach/lib/stage-auto-enroll", () => ({
  onLeadsEnteredStageSafe: vi.fn(async () => ({ stopped: 0, runsCreated: 0, leadsQueued: 0 })),
}));
import type { NextRequest } from "next/server";
import type { AuthContext } from "@/lib/api/auth";
import type { ResolvedPermissions } from "@/lib/api/permissions";
import { rankSuggestValues } from "@/lib/leads/value-suggestions";

// EDGEX-229: GET /api/v1/leads?suggest=<field> — values already in the leads this user can see, read with the list's
// own buildScopedQuery (same visibility), one allowlisted column, the most recent 5,000 leads, no counts.
// Non-DB: every client is a double.

const authenticateRequestMock = vi.fn();
const createServiceClientMock = vi.fn();
const createClientMock = vi.fn();
const getFeatureAccessMock = vi.fn();

vi.mock("@/lib/api/auth", () => ({ authenticateRequest: authenticateRequestMock }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: createServiceClientMock, createClient: createClientMock }));
vi.mock("@/industries/_loader", () => ({ getFeatureAccess: getFeatureAccessMock }));
vi.mock("@/lib/logger", () => ({ createRequestLogger: vi.fn(() => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn() })) }));
vi.mock("@/lib/leads/branch-membership", () => ({ branchMemberIds: vi.fn(async () => []), syncOriginMembership: vi.fn() }));
vi.mock("@/lib/leads/collaborators", () => ({ addLeadCollaborator: vi.fn() }));

function permissions(overrides: Partial<ResolvedPermissions> = {}): ResolvedPermissions {
  return {
    baseTier: "admin", allowedNavKeys: null, pipelineAccess: "all", listAccess: "all", leadScope: "all", sharedPoolListIds: new Set(),
    canAssignLeads: true, canEditLeads: true, canManageApplications: true, canManageClasses: true, canManageHR: true, canManageProjects: true,
    canApproveTime: true, canManageBilling: true, canExport: true, canSendSms: true, dashboardWidgets: null, inboxBlocked: false, ...overrides,
  };
}
function auth(overrides: Partial<AuthContext> = {}): AuthContext {
  return {
    userId: "admin-1", email: "a@example.com", tenantId: "tenant-1", role: "owner", industryId: "education_consultancy",
    positionId: null, positionSlug: null, branchId: null, branchMemberIds: [], permissions: permissions(), plan: "free",
    entitlements: {} as AuthContext["entitlements"], ...overrides,
  };
}
const fakeReq = (params: Record<string, string> = {}) => ({ nextUrl: { searchParams: new URLSearchParams(params) } }) as unknown as NextRequest;

type Call = [method: string, args: unknown[]];
type Rows = Record<string, string | null>[];

/** A postgrest-like chain: records calls; `.range(from, to)` resolves the page `pageFor(column, from)`. */
function chain(calls: Call[], pageFor: (column: string, from: number) => Rows) {
  const c: Record<string, unknown> = {};
  const rec = (m: string) => (...args: unknown[]) => { calls.push([m, args]); return c; };
  for (const m of ["select", "eq", "neq", "is", "or", "in", "not", "order", "gt", "gte", "lt", "lte", "ilike", "contains", "overlaps"]) c[m] = rec(m);
  c.range = (from: number, to: number) => {
    calls.push(["range", [from, to]]);
    const sel = calls.find(([m]) => m === "select");
    return Promise.resolve({ data: pageFor(String(sel?.[1][0]), from), error: null });
  };
  return c;
}

/** Service client double: `leads` chains go to `leadsChains`; `tenants` answers the config / timezone reads. */
function serviceDb(pageFor: ((column: string, from: number) => Rows) | null) {
  const leadsChains: Call[][] = [];
  return {
    leadsChains,
    from: (table: string) => {
      if (table === "tenants") {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { config: null } }), maybeSingle: () => Promise.resolve({ data: { timezone: null } }) }) }) };
      }
      if (table === "leads") {
        if (!pageFor) throw new Error("own scope must not read the plain leads table");
        const calls: Call[] = [];
        leadsChains.push(calls);
        return chain(calls, pageFor);
      }
      throw new Error(`unexpected table ${table}`);
    },
  };
}

const firstPageOnly = (rows: Rows) => (_column: string, from: number) => (from === 0 ? rows : []);

beforeEach(() => {
  authenticateRequestMock.mockReset();
  createServiceClientMock.mockReset();
  createClientMock.mockReset();
  getFeatureAccessMock.mockReset();
  getFeatureAccessMock.mockReturnValue(false);
  createClientMock.mockResolvedValue({ rpc: () => Promise.reject(new Error("no rpc expected for owner/admin")) });
});

describe("GET /api/v1/leads?suggest= (EDGEX-229)", () => {
  it("rejects a field that isn't on the allowlist with 400, before any leads query", async () => {
    authenticateRequestMock.mockResolvedValue(auth());
    const fake = serviceDb(() => []);
    createServiceClientMock.mockResolvedValue(fake);
    const { GET } = await import("./route");
    for (const field of ["email", "phone", "first_name", "custom_fields", "city,email", ""]) {
      const res = await GET(fakeReq({ suggest: field }));
      expect(res.status, field).toBe(400);
    }
    expect(fake.leadsChains).toHaveLength(0);
  });

  it("owner/admin: reads only the mapped column of the 5,000 most recent live leads, merges variants, most-used first, no counts", async () => {
    authenticateRequestMock.mockResolvedValue(auth());
    const fake = serviceDb(firstPageOnly([
      { city: "Kathmandu" }, { city: "kathmandu " }, { city: "KATHMANDU" }, { city: "Pokhara" }, { city: "Pokhara" }, { city: "Butwal" }, { city: "  " },
    ]));
    createServiceClientMock.mockResolvedValue(fake);
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ suggest: "city" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data).toEqual({ field: "city", values: ["Kathmandu", "Pokhara", "Butwal"] });
    // 5 pages of 1,000 = the 5,000-lead sample cap.
    expect(fake.leadsChains).toHaveLength(5);
    expect(fake.leadsChains.map((c) => c.find(([m]) => m === "range")?.[1])).toEqual([[0, 999], [1000, 1999], [2000, 2999], [3000, 3999], [4000, 4999]]);
    for (const calls of fake.leadsChains) {
      expect(calls.find(([m]) => m === "select")?.[1][0]).toBe("city"); // only the one column
      expect(calls).toContainEqual(["eq", ["tenant_id", "tenant-1"]]);
      expect(calls).toContainEqual(["is", ["deleted_at", null]]);
      expect(calls).toContainEqual(["not", ["city", "is", null]]);
      expect(calls).toContainEqual(["order", ["created_at", { ascending: false }]]);
    }
  });

  it("counselor / own scope: values come only through leads_visible_to_user() for their own id, never the plain table", async () => {
    authenticateRequestMock.mockResolvedValue(auth({ userId: "counselor-1", role: "staff" as AuthContext["role"], permissions: permissions({ baseTier: "member", leadScope: "own" }) }));
    const rpcCalls: Array<[string, unknown]> = [];
    const pageCalls: Call[][] = [];
    createClientMock.mockResolvedValue({
      rpc: (name: string, params: unknown) => {
        rpcCalls.push([name, params]);
        const calls: Call[] = [];
        pageCalls.push(calls);
        return chain(calls, firstPageOnly([{ city: "Biratnagar" }, { city: "Dharan" }, { city: "biratnagar" }]));
      },
    });
    createServiceClientMock.mockResolvedValue(serviceDb(null));
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ suggest: "city" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.values).toEqual(["Biratnagar", "Dharan"]);
    expect(rpcCalls.length).toBe(5);
    for (const [name, params] of rpcCalls) {
      expect(name).toBe("leads_visible_to_user");
      expect(params).toMatchObject({ p_tenant: "tenant-1", p_user: "counselor-1", p_scope: "own" });
    }
    for (const calls of pageCalls) expect(calls.find(([m]) => m === "select")?.[1][0]).toBe("city");
  });

  it("suggest_q narrows (contains, case-insensitive) and Location reads both City and Country", async () => {
    authenticateRequestMock.mockResolvedValue(auth());
    const fake = serviceDb((column, from) =>
      from !== 0 ? [] : column === "city" ? [{ city: "Kathmandu" }, { city: "Lalitpur" }] : [{ country: "Nepal" }, { country: "Netherlands" }],
    );
    createServiceClientMock.mockResolvedValue(fake);
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ suggest: "location", suggest_q: "NE" }));
    const body = await res.json();
    expect(body.data.values).toEqual(["Nepal", "Netherlands"]);
    const columns = new Set(fake.leadsChains.map((c) => c.find(([m]) => m === "select")?.[1][0]));
    expect(columns).toEqual(new Set(["city", "country"]));
  });

  it("a page error is a 503, never a partial list", async () => {
    authenticateRequestMock.mockResolvedValue(auth());
    const fake = serviceDb(() => []);
    const from = fake.from;
    fake.from = (table: string) => {
      const c = from(table) as Record<string, unknown>;
      if (table === "leads") c.range = () => Promise.resolve({ data: null, error: { message: "boom" } });
      return c as never;
    };
    createServiceClientMock.mockResolvedValue(fake);
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ suggest: "city" }));
    expect(res.status).toBe(503);
  });
});

describe("rankSuggestValues", () => {
  it("merges case / spacing variants into the most common spelling", () => {
    expect(rankSuggestValues(["kathmandu", "Kathmandu", "Kathmandu ", "KATHMANDU", "New  Road", "new road"])).toEqual(["Kathmandu", "New Road"]);
  });
  it("orders by frequency then A–Z, and keeps the top N", () => {
    const values = ["b", "a", "c", "c", "b", "c", null, 3, ""];
    expect(rankSuggestValues(values)).toEqual(["c", "b", "a"]);
    expect(rankSuggestValues(values, null, 2)).toEqual(["c", "b"]);
    const many = Array.from({ length: 80 }, (_, i) => `City ${String(i).padStart(2, "0")}`);
    expect(rankSuggestValues(many)).toHaveLength(50);
  });
  it("q narrows with contains, case-insensitive and trimmed", () => {
    expect(rankSuggestValues(["Kathmandu", "Pokhara", "Kathar"], "  KATH ")).toEqual(["Kathar", "Kathmandu"]);
  });
});
