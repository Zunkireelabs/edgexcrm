import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/industries/_shared/features/outreach/lib/stage-auto-enroll", () => ({
  onLeadsEnteredStageSafe: vi.fn(async () => ({ stopped: 0, runsCreated: 0, leadsQueued: 0 })),
}));
import type { NextRequest } from "next/server";
import type { AuthContext } from "@/lib/api/auth";
import type { ResolvedPermissions } from "@/lib/api/permissions";
import { legacyLeadsParamsToTree } from "@/lib/filters/legacy-leads-params";
import { encodeFilterTree, FILTER_PARAM } from "@/lib/filters/serialize";

// --- mocks -----------------------------------------------------------
//
// @/lib/api/permissions is deliberately NOT mocked — leadQueryScope / canSeeNav /
// isSharedPoolList are the real scoping logic this suite proves is actually wired
// into GET /api/v1/leads, not just correct in isolation (5.Ga/5.Gb).

const authenticateRequestMock = vi.fn();
const createServiceClientMock = vi.fn();
const createClientMock = vi.fn();
const getFeatureAccessMock = vi.fn();
const branchMemberIdsMock = vi.fn();

vi.mock("@/lib/api/auth", () => ({ authenticateRequest: authenticateRequestMock }));

// createClient() is the RLS-context client leads_visible_to_user() needs for auth.uid()
// (migration 179, wired into own-scope in this route by stage's ea18d789). It is called
// unconditionally at the top of GET regardless of scope, so every test needs it resolved —
// only the own-scope tests below actually inspect what was done with it.
vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: createServiceClientMock,
  createClient: createClientMock,
}));

vi.mock("@/industries/_loader", () => ({ getFeatureAccess: getFeatureAccessMock }));

vi.mock("@/lib/logger", () => ({
  createRequestLogger: vi.fn(() => ({ info: vi.fn(), error: vi.fn(), warn: vi.fn() })),
}));

// route.ts's own-scope cross-branch-pool visibility used to call
// sharedBranchLeadIdsForAssignee / unassignedCrossBranchLeadIds directly; stage's ea18d789
// moved that logic inside leads_visible_to_user() itself (p_cross_pool_slug), so only
// branchMemberIds (branch-scope) and syncOriginMembership (write path) are still live here.
vi.mock("@/lib/leads/branch-membership", () => ({
  branchMemberIds: branchMemberIdsMock,
  syncOriginMembership: vi.fn(),
}));

// route.ts only calls addLeadCollaborator (write path, on lead create) — own-scope
// visibility no longer goes through collaborator lookups here, that's the RPC's job now.
vi.mock("@/lib/leads/collaborators", () => ({
  addLeadCollaborator: vi.fn(),
}));

// --- fixtures ----------------------------------------------------------

function permissions(overrides: Partial<ResolvedPermissions> = {}): ResolvedPermissions {
  return {
    baseTier: "member",
    allowedNavKeys: null,
    pipelineAccess: "all",
    listAccess: "all",
    leadScope: "own",
    sharedPoolListIds: new Set(),
    canAssignLeads: false,
    canEditLeads: false,
    canManageApplications: false,
    canManageClasses: false,
    canManageHR: false,
    canManageProjects: false,
    canApproveTime: false,
    canManageBilling: false,
    canExport: false,
    canSendSms: false,
    dashboardWidgets: null,
    inboxBlocked: false,
    ...overrides,
  };
}

function authFixture(overrides: Partial<AuthContext> = {}): AuthContext {
  return {
    userId: "user-1",
    email: "human@example.com",
    tenantId: "tenant-1",
    role: "staff",
    industryId: "it_agency",
    positionId: null,
    positionSlug: null,
    branchId: null,
    branchMemberIds: [],
    permissions: permissions(),
    plan: "free",
    entitlements: {} as AuthContext["entitlements"],
    ...overrides,
  };
}

function fakeReq(params: Record<string, string> = {}): NextRequest {
  return { nextUrl: { searchParams: new URLSearchParams(params) } } as unknown as NextRequest;
}

type Call = [method: string, args: unknown[]];

// Chainable `leads` table double: records every eq/is/or/in/not call (in order)
// into `calls`, and terminates the real route's `.order(...).range(...)` tail
// with an empty successful page — good enough to prove which filters were
// applied without modelling actual row data.
function makeLeadsChain(calls: Call[]) {
  const record =
    (method: string) =>
    (...args: unknown[]) => {
      calls.push([method, args]);
      return chain;
    };
  const chain: Record<string, unknown> = {
    select: record("select"),
    eq: record("eq"),
    neq: record("neq"),
    is: record("is"),
    or: record("or"),
    in: record("in"),
    not: record("not"),
    // gt/gte/lt/lte/ilike/contains/overlaps: unexercised before the Phase 2
    // ?f=/legacy-toolbar equivalence tests below — those are the first tests
    // in this file to reach compileFilter's native fast path for these ops
    // (e.g. .contains() for a tag filter, which route.ts has called directly
    // since before this phase, just never under a test).
    gt: record("gt"),
    gte: record("gte"),
    lt: record("lt"),
    lte: record("lte"),
    ilike: record("ilike"),
    contains: record("contains"),
    overlaps: record("overlaps"),
    order: record("order"),
    range: () => Promise.resolve({ data: [], error: null, count: 0 }),
  };
  return chain;
}

function fakeDb(opts: { leadsCalls: Call[]; leadBranchesRows?: Array<{ lead_id: string }>; timezone?: string | null }) {
  return {
    from: (table: string) => {
      if (table === "leads") return makeLeadsChain(opts.leadsCalls);
      // EDGEX-114: the route reads the tenant's timezone (and config) once per request.
      if (table === "tenants") return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { config: null } }), maybeSingle: () => Promise.resolve({ data: { timezone: opts.timezone ?? null } }) }) }) };
      if (table === "lead_branches") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => Promise.resolve({ data: opts.leadBranchesRows ?? [] }),
            }),
          }),
        };
      }
      throw new Error(`unexpected table ${table} — getFeatureAccess should have skipped list resolution`);
    },
  };
}

type RpcCall = [name: string, params: unknown, opts: unknown];

// Own-scope's RLS-context client double: records every rpc(name, params, opts) call
// (this is where leads_visible_to_user() visibility is actually enforced — SQL-side,
// invisible to any eq()/is() call capture on the leads table) and terminates the
// route's chained .is(...).not(...).order(...).range(...) tail with an empty page.
function fakeUserClient(rpcCalls: RpcCall[]) {
  return {
    rpc: (name: string, params: unknown, opts: unknown) => {
      rpcCalls.push([name, params, opts]);
      const chain: Record<string, unknown> = {
        select: () => chain,
        is: () => chain,
        not: () => chain,
        eq: () => chain,
        order: () => chain,
        range: () => Promise.resolve({ data: [], error: null, count: 0 }),
      };
      return chain;
    },
  };
}

// FACET-COUNT-CONSISTENCY: assignee/collaborator facet counts are now the list's OWN query
// run with head:true, once per candidate person. This double serves that path: a
// `tenant_users` candidate list, plus a `leads` chain per count query that records its
// calls and resolves (thenable, like a real postgrest-js builder) with a count chosen by
// `countFor(calls)` — tests key that off the candidate id appearing in the recorded calls.
function facetDb(opts: { memberIds: string[]; countFor: (calls: Call[]) => number }) {
  const countChains: Call[][] = [];
  return {
    countChains,
    from: (table: string) => {
      if (table === "tenant_users") {
        return {
          select: () => ({
            eq: () => Promise.resolve({ data: opts.memberIds.map((user_id) => ({ user_id })), error: null }),
          }),
        };
      }
      if (table === "leads") {
        const calls: Call[] = [];
        countChains.push(calls);
        const chain = makeLeadsChain(calls) as Record<string, unknown>;
        chain.then = (resolve: (v: { data: null; error: null; count: number }) => void) =>
          resolve({ data: null, error: null, count: opts.countFor(calls) });
        return chain;
      }
      throw new Error(`unexpected table ${table}`);
    },
  };
}

const callsMention = (calls: Call[], needle: string) => JSON.stringify(calls).includes(needle);

describe("GET /api/v1/leads — counselor-scoping wiring", () => {
  beforeEach(() => {
    authenticateRequestMock.mockReset();
    createServiceClientMock.mockReset();
    createClientMock.mockReset();
    getFeatureAccessMock.mockReset();
    branchMemberIdsMock.mockReset();

    getFeatureAccessMock.mockReturnValue(false);
    branchMemberIdsMock.mockResolvedValue([]);
    // Default: resolved but unused — only own-scope tests below route a query through it.
    createClientMock.mockResolvedValue(fakeUserClient([]));
  });

  it("counselor (leadScope:'own') is routed through the uncapped leads_visible_to_user() RPC as scope 'own', scoped to their own userId", async () => {
    const rpcCalls: RpcCall[] = [];
    authenticateRequestMock.mockResolvedValue(
      authFixture({ userId: "user-1", permissions: permissions({ leadScope: "own" }) }),
    );
    createClientMock.mockResolvedValue(fakeUserClient(rpcCalls));
    // Own-scope never touches the plain service client's leads table — if it did, this
    // table double would be exercised too; asserting rpcCalls below is the real proof.
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));

    const { GET } = await import("./route");
    const res = await GET(fakeReq());

    expect(res.status).toBe(200);
    expect(rpcCalls).toEqual([
      [
        "leads_visible_to_user",
        { p_tenant: "tenant-1", p_user: "user-1", p_scope: "own" },
        { count: "exact" },
      ],
    ]);
  });

  it("counselor cannot widen or redirect scope via ?assigned_to= — the RPC is still called with the caller's own userId, not the client param", async () => {
    const rpcCalls: RpcCall[] = [];
    authenticateRequestMock.mockResolvedValue(
      authFixture({ userId: "user-1", permissions: permissions({ leadScope: "own" }) }),
    );
    createClientMock.mockResolvedValue(fakeUserClient(rpcCalls));
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));

    const { GET } = await import("./route");
    const res = await GET(fakeReq({ assigned_to: "other-user" }));

    expect(res.status).toBe(200);
    // The RPC's p_user is the authenticated caller — "other-user" never appears anywhere.
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0][1]).toEqual({ p_tenant: "tenant-1", p_user: "user-1", p_scope: "own" });
  });

  it("admin/owner (leadScope:'all') is not self-restricted, and ?assigned_to= IS honored", async () => {
    const calls: Call[] = [];
    authenticateRequestMock.mockResolvedValue(
      authFixture({ userId: "admin-1", role: "owner", permissions: permissions({ leadScope: "all" }) }),
    );
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: calls }));

    const { GET } = await import("./route");
    // A real uuid-shaped id — a non-uuid value like the old "other-user" fixture
    // is now correctly dropped by the UUID guard (it would 22P02 against the
    // real leads.assigned_to column; see compile.ts's sanitizeUuidCondition).
    const res = await GET(fakeReq({ assigned_to: "22222222-2222-2222-2222-222222222222" }));

    expect(res.status).toBe(200);
    // Only the client-requested filter appears — no self-restriction was ever applied.
    const assignedToCalls = calls.filter(([method, args]) => method === "eq" && args[0] === "assigned_to");
    expect(assignedToCalls).toEqual([["eq", ["assigned_to", "22222222-2222-2222-2222-222222222222"]]]);
  });

  it("branch-manager (leadScope:'team' + branchId) is routed through the uncapped leads_visible_to_user() RPC as scope 'branch', not the old hand-rolled lead_branches/.or() query (BRANCH-SCOPE-TRUNCATION-503-BRIEF)", async () => {
    const rpcCalls: RpcCall[] = [];
    // No lead_branches row given — if the route still fetched it, fakeDb's `from()`
    // would still resolve it (it's stubbed), but the real proof is rpcCalls below and
    // that the service-client leads table is never touched for the base query.
    const calls: Call[] = [];
    authenticateRequestMock.mockResolvedValue(
      authFixture({
        userId: "user-1",
        branchId: "branch-1",
        branchMemberIds: ["u1", "u2"],
        permissions: permissions({ leadScope: "team" }),
      }),
    );
    createClientMock.mockResolvedValue(fakeUserClient(rpcCalls));
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: calls }));

    const { GET } = await import("./route");
    const res = await GET(fakeReq());

    expect(res.status).toBe(200);
    expect(rpcCalls).toEqual([
      [
        "leads_visible_to_user",
        { p_tenant: "tenant-1", p_scope: "branch", p_branch_id: "branch-1" },
        { count: "exact" },
      ],
    ]);
    // The service client's leads table is never touched for the base query — no
    // .or(assigned_to.in.(…),id.in.(…)) built from an unbounded lead_branches fetch.
    expect(calls.some(([m]) => m === "or")).toBe(false);
    expect(calls).toEqual([]);
  });

  it("branch-manager scope never fetches lead_branches — the removed unbounded (PostgREST-capped-at-1000) shared-id query", async () => {
    const rpcCalls: RpcCall[] = [];
    let leadBranchesQueried = false;
    authenticateRequestMock.mockResolvedValue(
      authFixture({
        userId: "user-1",
        branchId: "branch-1",
        branchMemberIds: ["u1", "u2"],
        permissions: permissions({ leadScope: "team" }),
      }),
    );
    createClientMock.mockResolvedValue(fakeUserClient(rpcCalls));
    createServiceClientMock.mockResolvedValue({
      from: (table: string) => {
        if (table === "leads") return makeLeadsChain([]);
        if (table === "lead_branches") {
          leadBranchesQueried = true;
          return { select: () => ({ eq: () => ({ eq: () => Promise.resolve({ data: [] }) }) }) };
        }
        throw new Error(`unexpected table ${table}`);
      },
    });

    const { GET } = await import("./route");
    const res = await GET(fakeReq());

    expect(res.status).toBe(200);
    expect(leadBranchesQueried).toBe(false);
  });

  it("canSeeNav gate: a fixture without /leads nav access is forbidden before any query runs", async () => {
    authenticateRequestMock.mockResolvedValue(
      authFixture({ permissions: permissions({ allowedNavKeys: new Set(["/other"]) }) }),
    );

    const { GET } = await import("./route");
    const res = await GET(fakeReq());

    expect(res.status).toBe(403);
    expect(createServiceClientMock).not.toHaveBeenCalled();
  });
});

describe("GET /api/v1/leads — facets=source (dashboard-aggregates review fixes)", () => {
  beforeEach(() => {
    authenticateRequestMock.mockReset();
    createServiceClientMock.mockReset();
    createClientMock.mockReset();
    getFeatureAccessMock.mockReset();
    branchMemberIdsMock.mockReset();
    getFeatureAccessMock.mockReturnValue(false);
    branchMemberIdsMock.mockResolvedValue([]);
  });

  it("an empty pipeline allowlist returns options:[] and never calls the aggregate RPC — matches route.ts:370's .in(pipeline_id, []) zero-result semantics", async () => {
    const rpcCalls: RpcCall[] = [];
    authenticateRequestMock.mockResolvedValue(
      authFixture({
        userId: "admin-1",
        role: "owner",
        permissions: permissions({ leadScope: "all", pipelineAccess: { ids: new Set() } }),
      }),
    );
    createClientMock.mockResolvedValue(fakeUserClient(rpcCalls));
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));

    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "source" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data).toEqual({ facet: "source", options: [] });
    expect(rpcCalls).toEqual([]);
  });

  it("branch-manager facets=source resolves p_scope to 'branch' + p_branch_id — the same leads_visible_to_user() predicate the page query uses, not the deleted 'ids_any' id-array path", async () => {
    const rpcCalls: RpcCall[] = [];
    authenticateRequestMock.mockResolvedValue(
      authFixture({
        userId: "user-1",
        branchId: "branch-1",
        branchMemberIds: ["u1", "u2"],
        permissions: permissions({ leadScope: "team" }),
      }),
    );
    createClientMock.mockResolvedValue({
      // Two RPC shapes go through this same client here: the base page query
      // (leads_visible_to_user, chained with .select()/.range() but never executed
      // on this facets=source path) and lead_aggregates (facet — awaited directly,
      // real supabase-js's PostgrestFilterBuilder is thenable the same way).
      rpc: (name: string, params: unknown, opts: unknown) => {
        rpcCalls.push([name, params, opts]);
        if (name === "lead_aggregates") return Promise.resolve({ data: [], error: null });
        const chain: Record<string, unknown> = {
          select: () => chain,
          is: () => chain,
          not: () => chain,
          eq: () => chain,
          order: () => chain,
          range: () => Promise.resolve({ data: [], error: null, count: 0 }),
        };
        return chain;
      },
    });
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));

    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "source" }));
    expect(res.status).toBe(200);

    // Two RPCs: the base page query (leads_visible_to_user) and lead_aggregates (facet).
    const facetCall = rpcCalls.find(([name]) => name === "lead_aggregates");
    expect(facetCall).toBeDefined();
    const [, facetParams] = facetCall as RpcCall;
    expect((facetParams as Record<string, unknown>).p_scope).toBe("branch");
    expect((facetParams as Record<string, unknown>).p_branch_id).toBe("branch-1");
    expect((facetParams as Record<string, unknown>).p_ids_any_assigned_to).toBeUndefined();
    expect((facetParams as Record<string, unknown>).p_ids_any_lead_id).toBeUndefined();
  });

  it("scope.restrictToSelf without scope.userId throws instead of silently widening the facet to tenant-wide counts", async () => {
    authenticateRequestMock.mockResolvedValue(
      authFixture({
        userId: "",
        role: "staff",
        permissions: permissions({ leadScope: "own" }),
      }),
    );
    createClientMock.mockResolvedValue(fakeUserClient([]));
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));

    const { GET } = await import("./route");
    await expect(GET(fakeReq({ facets: "source" }))).rejects.toThrow(
      "leads/facets: scope.restrictToSelf requires scope.userId",
    );
  });

  it("facets=source for an explicitly requested staging list passes listIdEq and excludeListIds as never-both-present — mirrors the page query's either/or (route.ts:309-316) instead of ANDing them into a contradiction", async () => {
    const rpcCalls: RpcCall[] = [];
    getFeatureAccessMock.mockReturnValue(true);
    authenticateRequestMock.mockResolvedValue(
      authFixture({
        userId: "admin-1",
        role: "owner",
        permissions: permissions({ leadScope: "all" }),
      }),
    );
    createClientMock.mockResolvedValue({
      rpc: (name: string, params: unknown, opts: unknown) => {
        rpcCalls.push([name, params, opts]);
        return Promise.resolve({ data: [], error: null });
      },
    });
    createServiceClientMock.mockResolvedValue(
      fakeDbWithLists({
        leadsCalls: [],
        lists: [{ id: "list-mqc", slug: "migration-qc", is_staging: true, access: { mode: "all" } }],
      }),
    );

    const { GET } = await import("./route");
    const res = await GET(fakeReq({ list: "migration-qc", facets: "source" }));
    expect(res.status).toBe(200);
    expect(rpcCalls).toHaveLength(1);
    const [, rpcParams] = rpcCalls[0] as [string, Record<string, unknown>, unknown];
    expect(rpcParams.p_list_id_eq).toBe("list-mqc");
    expect(rpcParams.p_exclude_list_ids).toBeUndefined();
  });

  // EDGEX-281: the master view (no ?list) shows education's New Leads to owner/admin only; Migration QC stays hidden for everyone.
  async function excludedInMasterView(role: "owner" | "staff", industryId: string) {
    const rpcCalls: RpcCall[] = [];
    getFeatureAccessMock.mockReturnValue(true);
    authenticateRequestMock.mockResolvedValue(
      authFixture({ userId: "u-1", role, industryId, permissions: permissions({ leadScope: "all" }) }),
    );
    createClientMock.mockResolvedValue({
      rpc: (name: string, params: unknown, opts: unknown) => {
        rpcCalls.push([name, params, opts]);
        return Promise.resolve({ data: [], error: null });
      },
    });
    createServiceClientMock.mockResolvedValue(
      fakeDbWithLists({
        leadsCalls: [],
        lists: [
          { id: "list-new", slug: "new-leads", is_staging: true },
          { id: "list-mqc", slug: "migration-qc", is_staging: true },
          { id: "list-arch", slug: "archive", is_archive: true },
        ],
      }),
    );
    const { GET } = await import("./route");
    expect((await GET(fakeReq({ facets: "source" }))).status).toBe(200);
    const [, rpcParams] = rpcCalls[0] as [string, Record<string, unknown>, unknown];
    return rpcParams.p_exclude_list_ids;
  }

  it("EDGEX-281: education owner's All leads no longer excludes New Leads (Migration QC and archives stay hidden)", async () => {
    expect(await excludedInMasterView("owner", "education_consultancy")).toEqual(["list-mqc", "list-arch"]);
  });

  it("EDGEX-281: a staff caller still has New Leads excluded, and it_agency's own new-leads slug is untouched", async () => {
    expect(await excludedInMasterView("staff", "education_consultancy")).toEqual(["list-new", "list-mqc", "list-arch"]);
    expect(await excludedInMasterView("owner", "it_agency")).toEqual(["list-new", "list-mqc", "list-arch"]);
  });

  it("an RPC error from getSourceFacet surfaces as a 503 apiServiceUnavailable, not an unhandled 500 or empty options", async () => {
    authenticateRequestMock.mockResolvedValue(
      authFixture({
        userId: "admin-1",
        role: "owner",
        permissions: permissions({ leadScope: "all" }),
      }),
    );
    createClientMock.mockResolvedValue({
      rpc: () => Promise.resolve({ data: null, error: { message: "connection refused" } }),
    });
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));

    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "source" }));
    const body = await res.json();

    expect(res.status).toBe(503);
    expect(body.error.code).toBe("SERVICE_UNAVAILABLE");
  });
});

// --- LEADS-SERVER-PAGINATION-BRIEF: sort allow-list, count=0, list/funnel/recycle-bin ---

function fakeDbWithLists(opts: {
  leadsCalls: Call[];
  lists: Array<{
    id: string;
    slug: string;
    is_archive?: boolean;
    is_staging?: boolean;
    funnel_key?: string | null;
    access?: { mode: string; positionIds?: string[] };
  }>;
}) {
  return {
    from: (table: string) => {
      if (table === "leads") return makeLeadsChain(opts.leadsCalls);
      if (table === "lead_lists") {
        return {
          select: () => ({
            eq: () =>
              Promise.resolve({
                data: opts.lists.map((l) => ({
                  id: l.id,
                  slug: l.slug,
                  is_archive: l.is_archive ?? false,
                  is_staging: l.is_staging ?? false,
                  funnel_key: l.funnel_key ?? null,
                  access: l.access ?? { mode: "all" },
                })),
              }),
          }),
        };
      }
      if (table === "lead_branches") {
        return { select: () => ({ eq: () => ({ eq: () => Promise.resolve({ data: [] }) }) }) };
      }
      if (table === "tenants") {
        // education tenants read their follow-up threshold from tenants.config; null config = defaults
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { config: null } }) }) }) };
      }
      throw new Error(`unexpected table ${table}`);
    },
  };
}

describe("GET /api/v1/leads — sort/count/list/funnel/recycle-bin (LEADS-SERVER-PAGINATION-BRIEF)", () => {
  beforeEach(() => {
    authenticateRequestMock.mockReset();
    createServiceClientMock.mockReset();
    createClientMock.mockReset();
    getFeatureAccessMock.mockReset();
    branchMemberIdsMock.mockReset();
    branchMemberIdsMock.mockResolvedValue([]);
    createClientMock.mockResolvedValue(fakeUserClient([]));
    authenticateRequestMock.mockResolvedValue(
      authFixture({ userId: "admin-1", role: "owner", permissions: permissions({ leadScope: "all" }) }),
    );
  });

  it("rejects an unknown sort key with 422 instead of interpolating it into the query", async () => {
    getFeatureAccessMock.mockReturnValue(false);
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ sort: "custom_fields->x" }));
    expect(res.status).toBe(422);
  });

  it("rejects an invalid order value with 422", async () => {
    getFeatureAccessMock.mockReturnValue(false);
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ order: "sideways" }));
    expect(res.status).toBe(422);
  });

  it("defaults to created_at DESC with id DESC as the final tiebreaker (index-ordered, stable across pages)", async () => {
    const calls: Call[] = [];
    getFeatureAccessMock.mockReturnValue(false);
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: calls }));
    const { GET } = await import("./route");
    const res = await GET(fakeReq());
    expect(res.status).toBe(200);
    const orderCalls = calls.filter(([m]) => m === "order");
    expect(orderCalls).toEqual([
      ["order", ["created_at", { ascending: false }]],
      ["order", ["id", { ascending: false }]],
    ]);
  });

  // Column-header sorts (Nov 2026): each is a plain stored column allow-listed in the field registry; blanks sort last.
  it.each([
    ["phone", ["phone"]],
    ["ref_code", ["ref_code"]],
    ["location", ["country", "city"]],
    ["source", ["intake_source"]],
    ["intake_medium", ["intake_medium"]],
    ["archived_at", ["archived_at"]],
  ])("?sort=%s orders by %j with blanks last, then id", async (sortKey, columns) => {
    const calls: Call[] = [];
    getFeatureAccessMock.mockReturnValue(false);
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: calls }));
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ sort: sortKey, order: "asc" }));
    expect(res.status).toBe(200);
    expect(calls.filter(([m]) => m === "order")).toEqual([
      ...columns.map((c) => ["order", [c, { ascending: true, nullsFirst: false }]]),
      // The tiebreaker is always id DESC, whatever the sort direction (see route.ts).
      ["order", ["id", { ascending: false }]],
    ]);
  });

  it("descending still puts blanks last for a header-sorted column", async () => {
    const calls: Call[] = [];
    getFeatureAccessMock.mockReturnValue(false);
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: calls }));
    const { GET } = await import("./route");
    await GET(fakeReq({ sort: "phone", order: "desc" }));
    expect(calls.filter(([m]) => m === "order")[0]).toEqual(["order", ["phone", { ascending: false, nullsFirst: false }]]);
  });

  it.each(["assigned_to", "stage_id", "tags", "branch_id", "not_a_column"])("?sort=%s (not allow-listed) is a clean 422", async (sortKey) => {
    getFeatureAccessMock.mockReturnValue(false);
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ sort: sortKey }));
    expect(res.status).toBe(422);
  });

  it("?count=0 skips the exact count and returns the -1 sentinel, never a false 0", async () => {
    getFeatureAccessMock.mockReturnValue(false);
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ count: "0" }));
    const body = await res.json();
    expect(body.meta.total).toBe(-1);
    expect(body.meta.totalPages).toBe(-1);
  });

  it("?list=delete resolves to the recycle bin: deleted_at flips to NOT NULL, list_id filter is skipped entirely", async () => {
    const calls: Call[] = [];
    getFeatureAccessMock.mockReturnValue(true);
    createServiceClientMock.mockResolvedValue(
      fakeDbWithLists({ leadsCalls: calls, lists: [{ id: "list-delete", slug: "delete", is_staging: true }] }),
    );
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ list: "delete" }));
    expect(res.status).toBe(200);
    expect(calls).toContainEqual(["not", ["deleted_at", "is", null]]);
    expect(calls.some(([m, a]) => m === "is" && a[0] === "deleted_at")).toBe(false);
    expect(calls.some(([m, a]) => m === "eq" && a[0] === "list_id")).toBe(false);
  });

  it("?funnel=<key> resolves to .in(list_id, [...]) over every accessible stage-list sharing that funnel_key", async () => {
    const calls: Call[] = [];
    getFeatureAccessMock.mockReturnValue(true);
    createServiceClientMock.mockResolvedValue(
      fakeDbWithLists({
        leadsCalls: calls,
        lists: [
          { id: "l1", slug: "new", funnel_key: "lead_processing" },
          { id: "l2", slug: "contacted", funnel_key: "lead_processing" },
          { id: "l3", slug: "won", funnel_key: "sales_leads" },
        ],
      }),
    );
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ funnel: "lead_processing" }));
    expect(res.status).toBe(200);
    expect(calls).toContainEqual(["in", ["list_id", ["l1", "l2"]]]);
  });

  it("master view (no list/funnel) excludes BOTH archive and staging lists, not just archive", async () => {
    const calls: Call[] = [];
    getFeatureAccessMock.mockReturnValue(true);
    createServiceClientMock.mockResolvedValue(
      fakeDbWithLists({
        leadsCalls: calls,
        lists: [
          { id: "l1", slug: "archived-list", is_archive: true },
          { id: "l2", slug: "staging-list", is_staging: true },
          { id: "l3", slug: "normal-list" },
        ],
      }),
    );
    const { GET } = await import("./route");
    const res = await GET(fakeReq());
    expect(res.status).toBe(200);
    expect(calls).toContainEqual(["or", ["list_id.is.null,list_id.not.in.(l1,l2)"]]);
  });

  it("a staging list is 403 for a non-admin/owner even under an otherwise-open access mode", async () => {
    getFeatureAccessMock.mockReturnValue(true);
    authenticateRequestMock.mockResolvedValue(
      authFixture({ userId: "user-1", role: "staff", permissions: permissions({ leadScope: "own" }) }),
    );
    createServiceClientMock.mockResolvedValue(
      fakeDbWithLists({
        leadsCalls: [],
        lists: [{ id: "l1", slug: "staging-qc", is_staging: true, access: { mode: "all" } }],
      }),
    );
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ list: "staging-qc" }));
    expect(res.status).toBe(403);
  });
});

// --- pipeline-column-pagination Phase 1: ?stage= filter ---

describe("GET /api/v1/leads — ?stage= filter (pipeline-column-pagination Phase 1)", () => {
  const VALID_STAGE_ID = "11111111-2222-4333-8444-555555555555";

  beforeEach(() => {
    authenticateRequestMock.mockReset();
    createServiceClientMock.mockReset();
    createClientMock.mockReset();
    getFeatureAccessMock.mockReset();
    branchMemberIdsMock.mockReset();
    getFeatureAccessMock.mockReturnValue(false);
    branchMemberIdsMock.mockResolvedValue([]);
    createClientMock.mockResolvedValue(fakeUserClient([]));
    authenticateRequestMock.mockResolvedValue(
      authFixture({ userId: "admin-1", role: "owner", permissions: permissions({ leadScope: "all" }) }),
    );
  });

  it("applies a well-formed ?stage= as .eq('stage_id', <value>) — exact match, no widening", async () => {
    const calls: Call[] = [];
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: calls }));

    const { GET } = await import("./route");
    const res = await GET(fakeReq({ stage: VALID_STAGE_ID }));

    expect(res.status).toBe(200);
    expect(calls).toContainEqual(["eq", ["stage_id", VALID_STAGE_ID]]);
  });

  it("drops a malformed ?stage= value instead of interpolating it — no stage_id filter is applied", async () => {
    const calls: Call[] = [];
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: calls }));

    const { GET } = await import("./route");
    const res = await GET(fakeReq({ stage: "'; DROP TABLE leads; --" }));

    expect(res.status).toBe(200);
    expect(calls.some(([m, a]) => m === "eq" && a[0] === "stage_id")).toBe(false);
  });

  it("composes ?stage= with ?funnel= — both filters are applied together, neither silently drops the other", async () => {
    const calls: Call[] = [];
    getFeatureAccessMock.mockReturnValue(true);
    createServiceClientMock.mockResolvedValue(
      fakeDbWithLists({
        leadsCalls: calls,
        lists: [
          { id: "l1", slug: "new", funnel_key: "lead_processing" },
          { id: "l2", slug: "contacted", funnel_key: "lead_processing" },
        ],
      }),
    );

    const { GET } = await import("./route");
    const res = await GET(fakeReq({ funnel: "lead_processing", stage: VALID_STAGE_ID }));

    expect(res.status).toBe(200);
    expect(calls).toContainEqual(["in", ["list_id", ["l1", "l2"]]]);
    expect(calls).toContainEqual(["eq", ["stage_id", VALID_STAGE_ID]]);
  });

  it("composes ?stage= with ?search= — both filters are applied together", async () => {
    const calls: Call[] = [];
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: calls }));

    const { GET } = await import("./route");
    const res = await GET(fakeReq({ stage: VALID_STAGE_ID, search: "acme" }));

    expect(res.status).toBe(200);
    expect(calls).toContainEqual(["eq", ["stage_id", VALID_STAGE_ID]]);
    expect(calls.some(([m, a]) => m === "or" && String(a[0]).includes("acme"))).toBe(true);
  });
});

// --- ADVANCED-FILTERS-BRIEF Phase 2: ?f= vs legacy toolbar-param equivalence ---

function encodedTreeFor(legacyParams: Record<string, string>): string {
  return encodeFilterTree(legacyLeadsParamsToTree(new URLSearchParams(legacyParams)));
}

describe("GET /api/v1/leads — ?f= compiles through the SAME compileFilter() as legacy params (ADVANCED-FILTERS-BRIEF Phase 2)", () => {
  beforeEach(() => {
    authenticateRequestMock.mockReset();
    createServiceClientMock.mockReset();
    createClientMock.mockReset();
    getFeatureAccessMock.mockReset();
    branchMemberIdsMock.mockReset();
    getFeatureAccessMock.mockReturnValue(false);
    branchMemberIdsMock.mockResolvedValue([]);
    createClientMock.mockResolvedValue(fakeUserClient([]));
    authenticateRequestMock.mockResolvedValue(
      authFixture({ userId: "admin-1", role: "owner", permissions: permissions({ leadScope: "all" }) }),
    );
  });

  it("?status=contacted and its equivalent ?f= tree produce byte-identical query calls", async () => {
    const legacyCalls: Call[] = [];
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: legacyCalls }));
    const { GET } = await import("./route");
    const legacyRes = await GET(fakeReq({ status: "contacted" }));
    expect(legacyRes.status).toBe(200);

    const fCalls: Call[] = [];
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: fCalls }));
    const fRes = await GET(fakeReq({ [FILTER_PARAM]: encodedTreeFor({ status: "contacted" }) }));
    expect(fRes.status).toBe(200);

    expect(fCalls).toEqual(legacyCalls);
  });

  // EDGEX-114: a date filter counts days in the TENANT's timezone. A lead at 00:30 Nepal time on 9 Oct is "on 9 Oct".
  it("an `on` date filter spans the tenant-local day (Asia/Kathmandu), not the UTC day", async () => {
    const dateTree = { conjunction: "and" as const, conditions: [{ id: "d1", field: "created_at", op: "on" as const, value: "2026-10-09" }] };
    const run = async (timezone: string | null) => {
      const calls: Call[] = [];
      createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: calls, timezone }));
      const { GET } = await import("./route");
      const res = await GET(fakeReq({ [FILTER_PARAM]: encodeFilterTree(dateTree) }));
      expect(res.status).toBe(200);
      return calls.filter(([m, a]) => m === "or" && String(a[0]).includes("created_at")).map(([, a]) => a[0]);
    };
    const day = (from: string, to: string) => [`and(created_at.gte."${from}",created_at.lt."${to}")`];
    expect(await run("Asia/Kathmandu")).toEqual(day("2026-10-08T18:15:00.000Z", "2026-10-09T18:15:00.000Z"));
    expect(await run("America/New_York")).toEqual(day("2026-10-09T04:00:00.000Z", "2026-10-10T04:00:00.000Z"));
    expect(await run(null)).toEqual(day("2026-10-08T18:15:00.000Z", "2026-10-09T18:15:00.000Z")); // default tz
  });

  // Client report (Admizz, 2026-11-05): "search doesn't work when filters are on". With ?f= the typed search
  // (?search=) used to be dropped by the route.
  it("?f= tree + ?search= applies BOTH — identical to the legacy ?status= + ?search= calls", async () => {
    const legacyCalls: Call[] = [];
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: legacyCalls }));
    const { GET } = await import("./route");
    await GET(fakeReq({ status: "contacted", search: "akash" }));

    const fCalls: Call[] = [];
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: fCalls }));
    const res = await GET(fakeReq({ [FILTER_PARAM]: encodedTreeFor({ status: "contacted" }), search: "akash" }));
    expect(res.status).toBe(200);

    expect(fCalls.some(([m, a]) => m === "or" && String(a[0]).includes("akash"))).toBe(true);
    expect(fCalls).toEqual(legacyCalls);
  });

  it("?f= OR tree + ?search= : the search narrows on its own — it is ANDed with the OR group, not folded into it", async () => {
    const calls: Call[] = [];
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: calls }));
    const { GET } = await import("./route");
    const orTree = {
      conjunction: "or" as const,
      conditions: [
        { id: "c1", field: "status", op: "is" as const, value: "contacted" },
        { id: "c2", field: "status", op: "is" as const, value: "new" },
      ],
    };
    const res = await GET(fakeReq({ [FILTER_PARAM]: encodeFilterTree(orTree), search: "akash" }));
    expect(res.status).toBe(200);
    const orCalls = calls.filter(([m]) => m === "or").map(([, a]) => String(a[0]));
    expect(orCalls.filter((c) => c.includes("akash")).length).toBe(1);
    expect(orCalls.some((c) => c.includes("status.eq.contacted") && c.includes("status.eq.new"))).toBe(true);
  });

  it("?search= without ?f= is applied exactly once (not doubled by the new ?f= path)", async () => {
    const calls: Call[] = [];
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: calls }));
    const { GET } = await import("./route");
    await GET(fakeReq({ search: "akash" }));
    expect(calls.filter(([m, a]) => m === "or" && String(a[0]).includes("akash")).length).toBe(1);
  });

  it("?f= without ?search= is unchanged (no search condition is added)", async () => {
    const calls: Call[] = [];
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: calls }));
    const { GET } = await import("./route");
    await GET(fakeReq({ [FILTER_PARAM]: encodedTreeFor({ status: "contacted" }) }));
    expect(calls.some(([m, a]) => m === "or" && String(a[0]).toLowerCase().includes("first_name"))).toBe(false);
  });

  // EDGEX-163: lead_aggregates()'s p_search is one whole-string ILIKE with no display_id match, so
  // under a search its Source/Destination counts would contradict the list. They come back null.
  const noRpcClient = (rpcCalls: [string, Record<string, unknown>][]) => ({
    rpc: (name: string, params: Record<string, unknown>) => {
      rpcCalls.push([name, params]);
      return Promise.resolve({ data: [], error: null });
    },
  });

  it("?facets=source with ?f= + ?search= returns null counts and never calls lead_aggregates (the RPC's whole-string search can't match the list)", async () => {
    const rpcCalls: [string, Record<string, unknown>][] = [];
    createClientMock.mockResolvedValue(noRpcClient(rpcCalls));
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "source", [FILTER_PARAM]: encodedTreeFor({ status: "contacted" }), search: "akash" }));
    expect(res.status).toBe(200);
    expect(rpcCalls.filter(([n]) => n === "lead_aggregates")).toHaveLength(0);
  });

  it("?facets=destination&search=Ram Thapa returns destination:null and never calls lead_aggregates", async () => {
    const rpcCalls: [string, Record<string, unknown>][] = [];
    createClientMock.mockResolvedValue(noRpcClient(rpcCalls));
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "destination", search: "Ram Thapa" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data).toEqual({ facets: { destination: null } });
    expect(rpcCalls.filter(([n]) => n === "lead_aggregates")).toHaveLength(0);
  });

  it("?facets=source,assignee&search=PS-371 (single word, display id): source is null but assignee is still counted per person from the list's own query", async () => {
    const rpcCalls: [string, Record<string, unknown>][] = [];
    createClientMock.mockResolvedValue(noRpcClient(rpcCalls));
    createServiceClientMock.mockResolvedValue(
      facetDb({ memberIds: ["aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1"], countFor: (calls) => (callsMention(calls, "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1") ? 6 : 0) }),
    );
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "source,assignee", search: "PS-371" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data).toEqual({
      facets: { source: null, assignee: { options: [{ name: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1", count: 6 }] } },
    });
    expect(rpcCalls.filter(([n]) => n === "lead_aggregates")).toHaveLength(0);
  });

  it("legacy single ?facets=source + ?search= returns the null shape { facet, options: [], counts: null }", async () => {
    const rpcCalls: [string, Record<string, unknown>][] = [];
    createClientMock.mockResolvedValue(noRpcClient(rpcCalls));
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "source", search: "Ram Thapa" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data).toEqual({ facet: "source", options: [], counts: null });
    expect(rpcCalls.filter(([n]) => n === "lead_aggregates")).toHaveLength(0);
  });

  // "?facets=source with NO search → unchanged" is already proven by the branch-manager test above
  // ("branch-manager facets=source resolves p_scope…": lead_aggregates IS called) — no duplicate added.

  it("?tag=vip and its equivalent ?f= tree produce byte-identical query calls (native .contains() path)", async () => {
    const legacyCalls: Call[] = [];
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: legacyCalls }));
    const { GET } = await import("./route");
    await GET(fakeReq({ tag: "vip" }));

    const fCalls: Call[] = [];
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: fCalls }));
    await GET(fakeReq({ [FILTER_PARAM]: encodedTreeFor({ tag: "vip" }) }));

    expect(fCalls).toEqual(legacyCalls);
    expect(legacyCalls).toContainEqual(["contains", ["tags", ["vip"]]]);
  });

  it("?industry=__none__ and its equivalent ?f= tree produce byte-identical query calls (native .is(null) path)", async () => {
    const legacyCalls: Call[] = [];
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: legacyCalls }));
    const { GET } = await import("./route");
    await GET(fakeReq({ industry: "__none__" }));

    const fCalls: Call[] = [];
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: fCalls }));
    await GET(fakeReq({ [FILTER_PARAM]: encodedTreeFor({ industry: "__none__" }) }));

    expect(fCalls).toEqual(legacyCalls);
    expect(legacyCalls).toContainEqual(["is", ["prospect_industry", null]]);
  });

  it("?assignees=unassigned,<uuid> and its equivalent ?f= tree produce byte-identical query calls", async () => {
    const uuid = "11111111-2222-4333-8444-555555555555";
    const legacyCalls: Call[] = [];
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: legacyCalls }));
    const { GET } = await import("./route");
    await GET(fakeReq({ assignees: `unassigned,${uuid}` }));

    const fCalls: Call[] = [];
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: fCalls }));
    await GET(fakeReq({ [FILTER_PARAM]: encodedTreeFor({ assignees: `unassigned,${uuid}` }) }));

    expect(fCalls).toEqual(legacyCalls);
  });

  it("?collaborators=<id> and its equivalent ?f= tree both add the lead_collaborators!inner(user_id) embed and strip it from the response", async () => {
    // A real uuid-shaped id — "u1" is now correctly dropped by the UUID guard
    // (widened to cover Collaborators; see compile.ts's needsUuidGuard).
    const legacyCalls: Call[] = [];
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: legacyCalls }));
    const { GET } = await import("./route");
    await GET(fakeReq({ collaborators: "11111111-1111-1111-1111-111111111111" }));

    const fCalls: Call[] = [];
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: fCalls }));
    const fRes = await GET(fakeReq({ [FILTER_PARAM]: encodedTreeFor({ collaborators: "11111111-1111-1111-1111-111111111111" }) }));

    expect(fRes.status).toBe(200);
    expect(fCalls).toEqual(legacyCalls);
    expect(legacyCalls.some(([m, a]) => m === "select" && String(a[0]).includes("lead_collaborators!inner(user_id)"))).toBe(true);
  });

  // §COUNT-SPLIT / PGRST-EMBED regression (prod incident 2026-08-25, still reproducible 2026-10-02): a
  // branch/own-scope caller (routed through the leads_visible_to_user() RPC) used to apply the
  // Collaborators filter as a PostgREST embedded-resource filter (`lead_collaborators!inner(user_id)` +
  // an `.or(..., { referencedTable })`). PostgREST resolves such a filter against the RPC's own
  // `pgrst_call` alias instead of the joined table (42703 "column pgrst_call.user_id does not exist"),
  // 503ing the list — for the data request itself on some PostgREST versions, not just the count.
  // Mocked chains cannot prove PostgREST's behaviour, so the fix is asserted by SHAPE: for scoped callers
  // the "is any of" condition never reaches the PostgREST builder at all — it is passed to
  // leads_visible_to_user_with_collaborators() (migration 255) as p_collaborator_ids, and neither an
  // embed select nor a referencedTable filter is sent.
  it("branch-scope + ?collaborators= applies the filter IN SQL (leads_visible_to_user_with_collaborators) — no embed select, no referencedTable filter", async () => {
    const rpcCalls: RpcCall[] = [];
    const chainCalls: Call[] = [];
    authenticateRequestMock.mockResolvedValue(
      authFixture({
        userId: "user-1",
        branchId: "branch-1",
        branchMemberIds: ["u1", "u2"],
        permissions: permissions({ leadScope: "team" }),
      }),
    );
    createClientMock.mockResolvedValue({
      rpc: (name: string, params: unknown, opts: unknown) => {
        rpcCalls.push([name, params, opts]);
        const record = (m: string) => (...args: unknown[]) => {
          chainCalls.push([m, args]);
          return chain;
        };
        const chain: Record<string, unknown> = {
          select: record("select"),
          is: record("is"),
          not: record("not"),
          eq: record("eq"),
          in: record("in"),
          or: record("or"),
          order: record("order"),
          range: () => Promise.resolve({ data: [], error: null, count: 761 }),
        };
        return chain;
      },
    });
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));

    const { GET } = await import("./route");
    const res = await GET(fakeReq({ collaborators: "11111111-1111-1111-1111-111111111111" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    // ONE rpc call (the normal combined data+count — there is no embed filter left to split around).
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0][0]).toBe("leads_visible_to_user_with_collaborators");
    expect(rpcCalls[0][1]).toEqual({
      p_tenant: "tenant-1",
      p_scope: "branch",
      p_branch_id: "branch-1",
      p_collaborator_ids: ["11111111-1111-1111-1111-111111111111"],
    });
    expect(rpcCalls[0][2]).toEqual({ count: "exact" });
    // Nothing embed-shaped reaches the PostgREST builder.
    expect(JSON.stringify(chainCalls)).not.toContain("lead_collaborators");
    expect(chainCalls.some(([m]) => m === "or")).toBe(false);
    expect(body.meta.total).toBe(761);
  });

  it("without a collaborators filter, branch-scope still calls the plain leads_visible_to_user() with no p_collaborator_ids (unchanged)", async () => {
    const rpcCalls: RpcCall[] = [];
    authenticateRequestMock.mockResolvedValue(
      authFixture({
        userId: "user-1",
        branchId: "branch-1",
        branchMemberIds: ["u1", "u2"],
        permissions: permissions({ leadScope: "team" }),
      }),
    );
    createClientMock.mockResolvedValue(fakeUserClient(rpcCalls));
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));

    const { GET } = await import("./route");
    await GET(fakeReq({}));

    expect(rpcCalls[0][0]).toBe("leads_visible_to_user");
    expect(rpcCalls[0][1]).not.toHaveProperty("p_collaborator_ids");
  });

  it("own-scope (counselor) + ?collaborators= uses the same SQL-side filter, with p_scope 'own' and their own userId", async () => {
    const rpcCalls: RpcCall[] = [];
    authenticateRequestMock.mockResolvedValue(
      authFixture({ userId: "user-1", permissions: permissions({ leadScope: "own" }) }),
    );
    createClientMock.mockResolvedValue(fakeUserClient(rpcCalls));
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));

    const { GET } = await import("./route");
    await GET(fakeReq({ collaborators: "11111111-1111-1111-1111-111111111111,22222222-2222-2222-2222-222222222222" }));

    expect(rpcCalls[0][0]).toBe("leads_visible_to_user_with_collaborators");
    expect(rpcCalls[0][1]).toMatchObject({
      p_scope: "own",
      p_user: "user-1",
      p_collaborator_ids: ["11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"],
    });
  });

  it("owner/admin (plain leads table) keeps the embedded-resource filter — the SQL-side path is only for scoped callers", async () => {
    const leadsCalls: Call[] = [];
    authenticateRequestMock.mockResolvedValue(authFixture({ userId: "admin-1", permissions: permissions({ leadScope: "all" }) }));
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls }));
    createClientMock.mockResolvedValue({ rpc: () => Promise.reject(new Error("no rpc for owner/admin")) });

    const { GET } = await import("./route");
    await GET(fakeReq({ collaborators: "11111111-1111-1111-1111-111111111111" }));

    expect(leadsCalls.some(([m, a]) => m === "select" && String(a[0]).includes("lead_collaborators!inner(user_id)"))).toBe(true);
  });

  // Facet counts come from the list's own query (buildScopedQuery), so under branch scope
  // they go through leads_visible_to_user() — and, because that's the RPC-based shape the
  // §COUNT-SPLIT incident is about, EVERY one of those calls must be a head-only count:
  // never a combined data+count call, never a data page, never lead_aggregates().
  it("branch-scope ?facets=collaborator&collaborators=<id> counts each candidate with a head:true leads_visible_to_user_with_collaborators() call (the person as p_collaborator_ids) — never an embed filter, never lead_aggregates()", async () => {
    const rpcCalls: RpcCall[] = [];
    authenticateRequestMock.mockResolvedValue(
      authFixture({
        userId: "user-1",
        branchId: "branch-1",
        branchMemberIds: ["aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1", "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa2"],
        permissions: permissions({ leadScope: "team" }),
      }),
    );
    createClientMock.mockResolvedValue({
      rpc: (name: string, params: unknown, opts: unknown) => {
        rpcCalls.push([name, params, opts]);
        if (name === "lead_aggregates") return Promise.reject(new Error("discovery unavailable")); // degrades to members only
        if (name !== "leads_visible_to_user_with_collaborators") throw new Error(`unexpected rpc ${name}`);
        const chain: Record<string, unknown> = {
          select: () => chain,
          is: () => chain,
          not: () => chain,
          eq: () => chain,
          in: () => chain,
          or: () => chain,
          then: (resolve: (v: { data: null; error: null; count: number }) => void) =>
            resolve({ data: null, error: null, count: 4 }),
        };
        return chain;
      },
    });
    createServiceClientMock.mockResolvedValue(facetDb({ memberIds: ["aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1", "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa2"], countFor: () => 0 }));

    const { GET } = await import("./route");
    const res = await GET(
      fakeReq({ facets: "collaborator", collaborators: "11111111-1111-1111-1111-111111111111" }),
    );
    const body = await res.json();

    expect(res.status).toBe(200);
    // The one lead_aggregates() call is former-member DISCOVERY (ids only — this mock makes it
    // fail, which must degrade silently); every COUNT is a head-only leads_visible_to_user().
    expect(rpcCalls.filter(([name]) => name === "lead_aggregates")).toHaveLength(1);
    const countCalls = rpcCalls.filter(([name]) => name === "leads_visible_to_user_with_collaborators");
    expect(countCalls).toHaveLength(2); // one per candidate
    for (const [, , opts] of countCalls) {
      expect(opts).toEqual({ head: true, count: "exact" });
    }
    // Each count asks for exactly ONE person: the facet's own axis (the ?collaborators= selection) is
    // swapped for the candidate, never added to it.
    expect(countCalls.map(([, params]) => (params as { p_collaborator_ids: string[] }).p_collaborator_ids)).toEqual([["aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1"], ["aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa2"]]);
    expect(body.data.facets.collaborator.options).toEqual([
      { name: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1", count: 4 },
      { name: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa2", count: 4 },
    ]);
  });

  it("former-collaborator discovery under a ?search= asks lead_aggregates WITHOUT p_search (a search must not hide former collaborators); counts still use the list's own query", async () => {
    const rpcCalls: RpcCall[] = [];
    authenticateRequestMock.mockResolvedValue(
      authFixture({
        userId: "user-1",
        branchId: "branch-1",
        branchMemberIds: ["aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1"],
        permissions: permissions({ leadScope: "team" }),
      }),
    );
    createClientMock.mockResolvedValue({
      rpc: (name: string, params: unknown, opts: unknown) => {
        rpcCalls.push([name, params, opts]);
        if (name === "lead_aggregates") return Promise.resolve({ data: [], error: null });
        const chain: Record<string, unknown> = {
          select: () => chain,
          is: () => chain,
          not: () => chain,
          eq: () => chain,
          in: () => chain,
          or: () => chain,
          then: (resolve: (v: { data: null; error: null; count: number }) => void) =>
            resolve({ data: null, error: null, count: 2 }),
        };
        return chain;
      },
    });
    createServiceClientMock.mockResolvedValue(facetDb({ memberIds: ["aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1"], countFor: () => 0 }));
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "collaborator", search: "Ram Thapa" }));
    expect(res.status).toBe(200);
    const discovery = rpcCalls.filter(([name]) => name === "lead_aggregates");
    expect(discovery).toHaveLength(1);
    expect(discovery[0][1]).not.toHaveProperty("p_search");
  });

  it("a malformed ?f= (not valid base64url JSON) is a 422, never an unhandled throw", async () => {
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ [FILTER_PARAM]: "not-valid-base64url-json!!" }));
    expect(res.status).toBe(422);
  });

  it("an ?f= tree referencing an unknown field is a single 422 with all errors, not a throw mid-compile", async () => {
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));
    const { GET } = await import("./route");
    const tree = { conjunction: "and" as const, conditions: [{ id: "c1", field: "not_a_real_field", op: "is" as const, value: "x" }] };
    const res = await GET(fakeReq({ [FILTER_PARAM]: encodeFilterTree(tree) }));
    expect(res.status).toBe(422);
  });

  // ADVANCED-FILTERS-BRIEF Phase 3 addendum §E: treeToAggregateParams() pulled the
  // Phase 5 downgrade forward — a pure-AND, fully-expressible ?f= tree now DOES drive
  // real facet counts (superseding Phase 2's blanket counts:null-whenever-?f=-present
  // behavior below, which is now only a fallback for the non-expressible case).
  it("?facets=source with an EXPRESSIBLE ?f= tree computes real counts via treeToAggregateParams — not counts:null", async () => {
    createClientMock.mockResolvedValue({ rpc: () => Promise.resolve({ data: [], error: null }) });
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "source", [FILTER_PARAM]: encodedTreeFor({ status: "contacted" }) }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data).toEqual({ facet: "source", options: [] });
  });

  it("?facets=source with a NON-expressible ?f= tree (OR group) skips getSourceFacet entirely and returns counts:null, never partial/wrong counts", async () => {
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));
    const { GET } = await import("./route");
    const orTree = {
      conjunction: "and" as const,
      conditions: [],
      groups: [
        {
          conjunction: "or" as const,
          conditions: [
            { id: "c1", field: "status", op: "is" as const, value: "contacted" },
            { id: "c2", field: "status", op: "is" as const, value: "new" },
          ],
        },
      ],
    };
    const res = await GET(fakeReq({ facets: "source", [FILTER_PARAM]: encodeFilterTree(orTree) }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data).toEqual({ facet: "source", options: [], counts: null });
  });

  it("?facets=source,assignee with a NON-expressible ?f= tree: source is null (no number) but assignee is STILL counted exactly — it no longer depends on lead_aggregates() translation", async () => {
    createClientMock.mockResolvedValue({ rpc: () => Promise.reject(new Error("lead_aggregates must not be called")) });
    createServiceClientMock.mockResolvedValue(
      facetDb({ memberIds: ["aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1"], countFor: (calls) => (callsMention(calls, "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1") ? 6 : 0) }),
    );
    const { GET } = await import("./route");
    const containsTree = {
      conjunction: "and" as const,
      conditions: [{ id: "c1", field: "search", op: "contains" as const, value: "jane" }],
    };
    const res = await GET(fakeReq({ facets: "source,assignee", [FILTER_PARAM]: encodeFilterTree(containsTree) }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data).toEqual({
      facets: { source: null, assignee: { options: [{ name: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1", count: 6 }] } },
    });
  });

  it("?facets=assignee with a top-level OR tree returns assignee:null — no faithful per-person count exists, so no number rather than a wrong one", async () => {
    createServiceClientMock.mockResolvedValue(facetDb({ memberIds: ["aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1"], countFor: () => 9 }));
    const { GET } = await import("./route");
    const orTree = {
      conjunction: "or" as const,
      conditions: [
        { id: "c1", field: "status", op: "is" as const, value: "contacted" },
        { id: "c2", field: "status", op: "is" as const, value: "new" },
      ],
    };
    const res = await GET(fakeReq({ facets: "assignee", [FILTER_PARAM]: encodeFilterTree(orTree) }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data).toEqual({ facets: { assignee: null } });
  });

  it("?facets=source,assignee: source from lead_aggregates(), assignee counted per person from the list's own query (unassigned included, zero counts dropped, sorted by count)", async () => {
    const rpcCalls: unknown[] = [];
    createClientMock.mockResolvedValue({
      rpc: (name: string, params: unknown) => {
        rpcCalls.push([name, params]);
        return Promise.resolve({
          data: [{ dimension: "intake_source", key: "Facebook", bucket: "all", cnt: 3 }],
          error: null,
        });
      },
    });
    const db = facetDb({
      memberIds: ["aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1", "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa2"],
      countFor: (calls) => (callsMention(calls, "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1") ? 5 : callsMention(calls, "assigned_to.is.null") ? 2 : 0),
    });
    createServiceClientMock.mockResolvedValue(db);
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "source,assignee" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data).toEqual({
      facets: {
        source: { options: [{ name: "Facebook", count: 3 }] },
        assignee: {
          options: [
            { name: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1", count: 5 },
            { name: "unassigned", count: 2 },
          ],
        },
      },
    });
    expect(rpcCalls.length).toBe(1); // source only — assignee never touches lead_aggregates()
    expect(db.countChains).toHaveLength(3); // user-1, user-2, unassigned
  });

  it("?facets=source,assignee,collaborator,destination: source+destination via lead_aggregates(), assignee+collaborator via the list's own query", async () => {
    const rpcCalls: unknown[] = [];
    createClientMock.mockResolvedValue({
      rpc: (name: string, params: unknown) => {
        rpcCalls.push([name, params]);
        return Promise.resolve({
          data: [
            { dimension: "intake_source", key: "Facebook", bucket: "all", cnt: 3 },
            { dimension: "destination", key: "UK", bucket: "all", cnt: 9 },
          ],
          error: null,
        });
      },
    });
    createServiceClientMock.mockResolvedValue(facetDb({ memberIds: ["aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa2"], countFor: () => 7 }));
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "source,assignee,collaborator,destination" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.facets.source).toEqual({ options: [{ name: "Facebook", count: 3 }] });
    expect(body.data.facets.destination).toEqual({ options: [{ name: "UK", count: 9 }] });
    expect(body.data.facets.collaborator).toEqual({ options: [{ name: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa2", count: 7 }] });
    expect(body.data.facets.assignee).toEqual({
      options: [
        { name: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa2", count: 7 },
        { name: "unassigned", count: 7 },
      ],
    });
    expect(rpcCalls.length).toBe(3); // source + destination + the collaborator facet's former-member discovery
  });

  it("?facets=collaborator counts each person with the list's own filter, replacing the URL's ?collaborators= axis with that one person — the axis being faceted must not filter itself", async () => {
    const other = "22222222-2222-2222-2222-222222222222";
    const candidate = "33333333-3333-3333-3333-333333333333";
    const db = facetDb({ memberIds: [candidate], countFor: () => 1 });
    createServiceClientMock.mockResolvedValue(db);
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "collaborator", collaborators: other, status: "contacted" }));
    expect(res.status).toBe(200);
    expect(db.countChains).toHaveLength(1);
    const calls = db.countChains[0];
    expect(callsMention(calls, other)).toBe(false); // own axis replaced, not AND-ed
    expect(callsMention(calls, candidate)).toBe(true);
    expect(callsMention(calls, "contacted")).toBe(true); // every OTHER filter still applies
  });

  // The client-reported bug: the Stage filter narrowed the list but not the counts.
  it("?facets=collaborator&stage=<id> applies the stage (and pipeline) scope to every count — the count and the list can't disagree on Stage", async () => {
    const stage = "44444444-4444-4444-4444-444444444444";
    const pipeline = "55555555-5555-5555-5555-555555555555";
    const db = facetDb({ memberIds: ["66666666-6666-6666-6666-666666666666"], countFor: () => 2 });
    createServiceClientMock.mockResolvedValue(db);
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "collaborator", stage, pipeline }));
    expect(res.status).toBe(200);
    const calls = db.countChains[0];
    expect(calls).toContainEqual(["eq", ["stage_id", stage]]);
    expect(calls).toContainEqual(["eq", ["pipeline_id", pipeline]]);
  });

  it("?facets=source,destination&stage=<id>&pipeline=<id> passes the stage and pipeline to lead_aggregates() (migration 253) — Source/Destination counts honor the same scope as the list, and are no longer hidden", async () => {
    const stage = "44444444-4444-4444-4444-444444444444";
    const pipeline = "55555555-5555-5555-5555-555555555555";
    const rpcParams: Record<string, unknown>[] = [];
    createClientMock.mockResolvedValue({
      rpc: (_name: string, params: Record<string, unknown>) => {
        rpcParams.push(params);
        return Promise.resolve({
          data: [
            { dimension: "intake_source", key: "Facebook", bucket: "all", cnt: 3 },
            { dimension: "destination", key: "UK", bucket: "all", cnt: 9 },
          ],
          error: null,
        });
      },
    });
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "source,destination", stage, pipeline }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.facets.source).toEqual({ options: [{ name: "Facebook", count: 3 }] });
    expect(body.data.facets.destination).toEqual({ options: [{ name: "UK", count: 9 }] });
    expect(rpcParams).toHaveLength(2);
    for (const p of rpcParams) {
      expect(p.p_stage_eq).toBe(stage);
      expect(p.p_pipeline_eq).toBe(pipeline);
    }
  });

  it("without ?stage=/?pipeline= the RPC call carries NO p_stage_eq/p_pipeline_eq — safe against a database that hasn't received migration 253", async () => {
    const rpcParams: Record<string, unknown>[] = [];
    createClientMock.mockResolvedValue({
      rpc: (_name: string, params: Record<string, unknown>) => {
        rpcParams.push(params);
        return Promise.resolve({ data: [], error: null });
      },
    });
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));
    const { GET } = await import("./route");
    await GET(fakeReq({ facets: "source" }));
    expect(rpcParams[0]).not.toHaveProperty("p_stage_eq");
    expect(rpcParams[0]).not.toHaveProperty("p_pipeline_eq");
  });

  // Former team members: lead_collaborators rows outlive team membership, so a collaborator can
  // be absent from tenant_users. Their ids are DISCOVERED from lead_aggregates()'s collaborator
  // dimension, but their NUMBER still comes from the list's own query — like every other person.
  it("?facets=collaborator lists a former member (discovered via lead_aggregates, counted via the list query, labelled from their user record)", async () => {
    const member = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1";
    const former = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbb2";
    createClientMock.mockResolvedValue({
      rpc: () =>
        Promise.resolve({
          data: [
            { dimension: "collaborator", key: member, bucket: "all", cnt: 5 },
            { dimension: "collaborator", key: former, bucket: "all", cnt: 4 },
          ],
          error: null,
        }),
    });
    const db = facetDb({
      memberIds: [member],
      countFor: (calls) => (callsMention(calls, former) ? 3 : callsMention(calls, member) ? 5 : 0),
    });
    createServiceClientMock.mockResolvedValue({
      ...db,
      auth: { admin: { getUserById: async () => ({ data: { user: { email: "ex@example.com" } } }) } },
    });
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "collaborator" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.facets.collaborator.options).toEqual([
      { name: member, count: 5 },
      { name: former, count: 3, former: true, label: "ex@example.com" }, // 3 = the LIST's count, not the aggregate's 4
    ]);
    expect(db.countChains).toHaveLength(2);
  });

  it("a failed former-member discovery degrades to current members only — never an error, never a wrong count", async () => {
    const member = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1";
    createClientMock.mockResolvedValue({ rpc: () => Promise.reject(new Error("rpc down")) });
    createServiceClientMock.mockResolvedValue(facetDb({ memberIds: [member], countFor: () => 2 }));
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "collaborator" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.facets.collaborator.options).toEqual([{ name: member, count: 2 }]);
  });

  // THE consistency guard. A facet count is only trustworthy if it is the list's own filter
  // plus one person. For a battery of filter combinations, run the list (no collaborator
  // axis) and a collaborator-facet count for one person, then require the two recorded query
  // chains to be IDENTICAL once the candidate's own clause and the parts that legitimately
  // differ (select projection, ordering) are removed. If someone adds a filter/scope to the
  // list path but not the facet path (or vice versa) — the drift that caused the reported
  // count-vs-rows mismatch — this fails the build.
  const PARITY_CASES: Array<[string, Record<string, string>]> = [
    ["status", { status: "contacted" }],
    ["stage scope", { stage: "44444444-4444-4444-4444-444444444444" }],
    ["pipeline scope", { pipeline: "55555555-5555-5555-5555-555555555555" }],
    ["tag", { tag: "vip" }],
    ["search (contains)", { search: "jane" }],
    ["source", { source: "Facebook,Google" }],
    ["created window", { created: "week" }],
    ["industry none", { industry: "__none__" }],
    ["include_converted", { include_converted: "1" }],
    ["assignees", { assignees: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa9" }],
    ["stage + status + search", { stage: "44444444-4444-4444-4444-444444444444", status: "new", search: "x" }],
  ];

  it.each(PARITY_CASES)("facet count chain == list chain (+ the person): %s", async (_name, params) => {
    const candidate = "77777777-7777-7777-7777-777777777777";
    // Relative-date filters (`created=week`) compile a cutoff from `new Date()`, so two requests a
    // millisecond apart differ only in that timestamp — normalise ISO timestamps so the comparison
    // is about the SHAPE of the query, not the clock.
    const ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;
    const strip = (calls: Call[]) =>
      calls
        .filter(([m, args]) => m !== "select" && m !== "order" && !JSON.stringify(args).includes(candidate))
        .map(([m, args]) => JSON.parse(JSON.stringify([m, args]).replace(ISO, "<ts>")));

    const listCalls: Call[] = [];
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: listCalls }));
    const { GET } = await import("./route");
    expect((await GET(fakeReq(params))).status).toBe(200);

    const db = facetDb({ memberIds: [candidate], countFor: () => 1 });
    createServiceClientMock.mockResolvedValue(db);
    expect((await GET(fakeReq({ ...params, facets: "collaborator" }))).status).toBe(200);

    expect(db.countChains).toHaveLength(1);
    expect(strip(db.countChains[0])).toEqual(strip(listCalls));
    // ...and the person really was added (the count isn't the unfiltered list).
    expect(callsMention(db.countChains[0], candidate)).toBe(true);
  });

  // The client's exact report: pick the Intake filter, then open Collaborators (and Assigned to) —
  // no names. Cause: `intake_term` wasn't on the SQL counting function's short field whitelist, so
  // counts were switched off and the pickers fell back to the 25 loaded rows. Facets are now the
  // list's own query, so any filter — Intake included — must leave both pickers fully populated.
  it("Intake filter + Collaborators/Assigned-to facets: both are counted, with the Intake condition applied to every count (regression: pickers went empty)", async () => {
    const member = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaa1";
    authenticateRequestMock.mockResolvedValue(
      authFixture({
        industryId: "education_consultancy", // Intake is an education-only field
        role: "owner",
        permissions: permissions({ leadScope: "all" }),
      }),
    );
    createClientMock.mockResolvedValue({ rpc: () => Promise.resolve({ data: [], error: null }) });
    const db = facetDb({ memberIds: [member], countFor: () => 7 });
    createServiceClientMock.mockResolvedValue({
      ...db,
      from: (table: string) =>
        table === "tenants"
          ? { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { config: null }, error: null }) }) }) }
          : db.from(table),
    });
    const tree = {
      conjunction: "and" as const,
      conditions: [{ id: "i1", field: "intake_term", op: "is" as const, value: "November 2026" }],
    };
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "collaborator,assignee", [FILTER_PARAM]: encodeFilterTree(tree) }));
    const body = await res.json();

    expect(res.status).toBe(200);
    // Neither picker is "no answer" (null) and neither is empty — the member is listed with the count.
    expect(body.data.facets.collaborator).toEqual({ options: [{ name: member, count: 7 }] });
    expect(body.data.facets.assignee.options).toEqual(
      expect.arrayContaining([{ name: member, count: 7 }, { name: "unassigned", count: 7 }]),
    );
    // Every one of those counts really carries the Intake condition (else the number would ignore it).
    expect(db.countChains.length).toBeGreaterThanOrEqual(3);
    for (const calls of db.countChains) expect(callsMention(calls, "November 2026")).toBe(true);
  });

  it("a failing per-person count surfaces as 503 — a half-answered facet is never returned as if complete", async () => {
    createServiceClientMock.mockResolvedValue({
      from: (table: string) => {
        if (table === "tenant_users") {
          return { select: () => ({ eq: () => Promise.resolve({ data: [{ user_id: "u1" }], error: null }) }) };
        }
        const calls: Call[] = [];
        const chain = makeLeadsChain(calls) as Record<string, unknown>;
        chain.then = (resolve: (v: { data: null; error: { message: string }; count: null }) => void) =>
          resolve({ data: null, error: { message: "boom" }, count: null });
        return chain;
      },
    });
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "assignee" }));
    expect(res.status).toBe(503);
  });

  it("?facets=source WITHOUT ?f= is completely unaffected — still returns the legacy {facet,options} shape", async () => {
    createClientMock.mockResolvedValue({ rpc: () => Promise.resolve({ data: [], error: null }) });
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "source" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data).toEqual({ facet: "source", options: [] });
  });
});

// EDGEX-126 footer summary: ?facets=summary -> { stages, needFollowUp } over the WHOLE filtered set.
describe("GET /api/v1/leads — facets=summary (EDGEX-126 footer)", () => {
  beforeEach(() => {
    authenticateRequestMock.mockReset();
    createServiceClientMock.mockReset();
    createClientMock.mockReset();
    getFeatureAccessMock.mockReset();
    branchMemberIdsMock.mockReset();
    getFeatureAccessMock.mockReturnValue(false);
    branchMemberIdsMock.mockResolvedValue([]);
  });

  const LIST_ROWS = [
    { dimension: "list", key: "list-a", bucket: "all", cnt: 3 },
    { dimension: "list", key: "list-b", bucket: "all", cnt: 2 },
    { dimension: "list", key: "(none)", bucket: "all", cnt: 4 },
    { dimension: "intake_source", key: "Facebook", bucket: "all", cnt: 9 },
  ];

  // Any chained builder call returns the chain; awaiting it resolves a head count. lead_aggregates resolves rows.
  function summaryClient(rpcCalls: RpcCall[], headCount: number) {
    return {
      rpc: (name: string, params: unknown, opts: unknown) => {
        rpcCalls.push([name, params, opts]);
        if (name === "lead_aggregates") return Promise.resolve({ data: LIST_ROWS, error: null });
        const chain: Record<string, unknown> = new Proxy(
          {},
          {
            get: (_t, prop) =>
              prop === "then"
                ? (resolve: (v: unknown) => void) => resolve({ data: null, error: null, count: headCount })
                : () => chain,
          },
        );
        return chain;
      },
    };
  }

  function eduDb(countChains: Call[][], headCount: number, opts?: { countFor?: (calls: Call[]) => number }) {
    return {
      from: (table: string) => {
        if (table === "tenants") {
          return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { config: null }, error: null }) }) }) };
        }
        if (table === "lead_lists") {
          return { select: () => ({ eq: () => Promise.resolve({ data: [{ id: "aaaaaaaa-0000-4000-8000-00000000000a" }, { id: "bbbbbbbb-0000-4000-8000-00000000000b" }, { id: "cccccccc-0000-4000-8000-00000000000c" }], error: null }) }) };
        }
        if (table === "leads") {
          const calls: Call[] = [];
          countChains.push(calls);
          const chain = makeLeadsChain(calls) as Record<string, unknown>;
          chain.then = (resolve: (v: unknown) => void) =>
            resolve({ data: null, error: null, count: opts?.countFor ? opts.countFor(calls) : headCount });
          return chain;
        }
        throw new Error(`unexpected table ${table}`);
      },
    };
  }

  it("admin: stages = distinct non-empty lists from ONE lead_aggregates call; needFollowUp = ONE head count carrying the follow_up_needed predicate", async () => {
    const rpcCalls: RpcCall[] = [];
    const countChains: Call[][] = [];
    authenticateRequestMock.mockResolvedValue(
      authFixture({ role: "owner", industryId: "education_consultancy", permissions: permissions({ leadScope: "all" }) }),
    );
    createClientMock.mockResolvedValue(summaryClient(rpcCalls, 0));
    createServiceClientMock.mockResolvedValue(eduDb(countChains, 7));
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "summary" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data).toEqual({ facets: { summary: { stages: 2, needFollowUp: 7 } } });
    expect(rpcCalls.filter(([n]) => n === "lead_aggregates")).toHaveLength(1);
    expect((rpcCalls[0][1] as { p_tenant: string }).p_tenant).toBe("tenant-1");
    expect(countChains).toHaveLength(1);
    expect(callsMention(countChains[0], "on_hold.eq.false")).toBe(true);
    expect(callsMention(countChains[0], "last_touched_at")).toBe(true);
  });

  it("counselor (own scope): the aggregate runs with p_scope 'own' + their user id, and the follow-up count goes through the visibility RPC — never the whole tenant", async () => {
    const rpcCalls: RpcCall[] = [];
    authenticateRequestMock.mockResolvedValue(
      authFixture({ userId: "counselor-1", industryId: "education_consultancy", permissions: permissions({ leadScope: "own" }) }),
    );
    createClientMock.mockResolvedValue(summaryClient(rpcCalls, 4));
    createServiceClientMock.mockResolvedValue(eduDb([], 0));
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "summary" }));
    const body = await res.json();
    expect(body.data.facets.summary).toEqual({ stages: 2, needFollowUp: 4 });
    const agg = rpcCalls.find(([n]) => n === "lead_aggregates")!;
    expect(agg[1]).toMatchObject({ p_scope: "own", p_user: "counselor-1", p_tenant: "tenant-1" });
    expect(rpcCalls.some(([n]) => n.startsWith("leads_visible_to_user"))).toBe(true);
  });

  it("an OR tree yields null for both numbers — never a partial or page-scoped guess", async () => {
    const rpcCalls: RpcCall[] = [];
    const countChains: Call[][] = [];
    authenticateRequestMock.mockResolvedValue(
      authFixture({ role: "owner", industryId: "education_consultancy", permissions: permissions({ leadScope: "all" }) }),
    );
    createClientMock.mockResolvedValue(summaryClient(rpcCalls, 0));
    createServiceClientMock.mockResolvedValue(eduDb(countChains, 7));
    const orTree = {
      conjunction: "or" as const,
      conditions: [
        { id: "a", field: "status", op: "is" as const, value: "new" },
        { id: "b", field: "status", op: "is" as const, value: "contacted" },
      ],
    };
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "summary", [FILTER_PARAM]: encodeFilterTree(orTree) }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.facets.summary).toEqual({ stages: null, needFollowUp: null });
    expect(rpcCalls.filter(([n]) => n === "lead_aggregates")).toHaveLength(0);
    expect(countChains).toHaveLength(0);
  });

  it("with a search term the stage count is exact per list (the RPC's p_search has no display-id match): one head count per lead list with that list ANDed on, lists with 0 not counted", async () => {
    const rpcCalls: RpcCall[] = [];
    const countChains: Call[][] = [];
    authenticateRequestMock.mockResolvedValue(
      authFixture({ role: "owner", industryId: "education_consultancy", permissions: permissions({ leadScope: "all" }) }),
    );
    createClientMock.mockResolvedValue(summaryClient(rpcCalls, 0));
    createServiceClientMock.mockResolvedValue(
      eduDb(countChains, 0, { countFor: (calls) => (callsMention(calls, "aaaaaaaa-0000-4000-8000-00000000000a") ? 5 : callsMention(calls, "bbbbbbbb-0000-4000-8000-00000000000b") ? 2 : 0) }),
    );
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "summary", search: "LOC-ADM" }));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.data.facets.summary.stages).toBe(2);
    expect(rpcCalls.filter(([n]) => n === "lead_aggregates")).toHaveLength(0);
    // 3 lists + 1 follow-up count, every one through the list's own chain
    expect(countChains).toHaveLength(4);
    for (const c of countChains) expect(callsMention(c, "LOC-ADM")).toBe(true);
  });

  it("an empty pipeline allowlist returns zeros without touching the aggregate", async () => {
    const rpcCalls: RpcCall[] = [];
    authenticateRequestMock.mockResolvedValue(
      authFixture({ role: "owner", industryId: "education_consultancy", permissions: permissions({ leadScope: "all", pipelineAccess: { ids: new Set() } }) }),
    );
    createClientMock.mockResolvedValue(summaryClient(rpcCalls, 0));
    createServiceClientMock.mockResolvedValue(eduDb([], 0));
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "summary" }));
    const body = await res.json();
    expect(body.data.facets.summary).toEqual({ stages: 0, needFollowUp: 0 });
    expect(rpcCalls).toEqual([]);
  });
});

// Collaborators "is none of" (migration 282; client request Manish/Admizz Nov 2026). The exclusion cannot be an
// embedded filter, so for EVERY role it is lifted out of the tree and the whole request runs over a SQL function.
// Asserted by SHAPE (mocked chains can't prove SQL): which rpc is called, with which args, and that nothing
// embed-shaped reaches the PostgREST builder.
describe("GET /api/v1/leads — Collaborators 'is none of' runs in SQL for every role (migration 282)", () => {
  const A = "11111111-1111-1111-1111-111111111111";
  const B = "22222222-2222-2222-2222-222222222222";
  const treeParam = (conditions: Array<{ id: string; field: string; op: string; value?: unknown }>, conjunction: "and" | "or" = "and") =>
    encodeFilterTree({ conjunction, conditions } as Parameters<typeof encodeFilterTree>[0]);

  function recordingRpc(rpcCalls: RpcCall[], chainCalls: Call[], count = 5) {
    return (name: string, params: unknown, opts: unknown) => {
      rpcCalls.push([name, params, opts]);
      const record = (m: string) => (...args: unknown[]) => { chainCalls.push([m, args]); return chain; };
      const chain: Record<string, unknown> = {
        select: record("select"), is: record("is"), not: record("not"), eq: record("eq"), in: record("in"), or: record("or"), order: record("order"),
        range: () => Promise.resolve({ data: [], error: null, count }),
      };
      return chain;
    };
  }

  beforeEach(() => {
    authenticateRequestMock.mockReset();
    createServiceClientMock.mockReset();
    createClientMock.mockReset();
    getFeatureAccessMock.mockReset();
    branchMemberIdsMock.mockReset();
    getFeatureAccessMock.mockReturnValue(false);
    branchMemberIdsMock.mockResolvedValue([]);
    createClientMock.mockResolvedValue(fakeUserClient([]));
  });

  it("owner/admin: the tenant-wide SQL function on the SERVICE client with the exclude list — no embed, no plain leads read", async () => {
    authenticateRequestMock.mockResolvedValue(authFixture({ userId: "admin-1", role: "owner", permissions: permissions({ leadScope: "all" }) }));
    const rpcCalls: RpcCall[] = [];
    const chainCalls: Call[] = [];
    createServiceClientMock.mockResolvedValue({ rpc: recordingRpc(rpcCalls, chainCalls, 42), from: () => { throw new Error("must not read leads directly"); } });

    const { GET } = await import("./route");
    const res = await GET(fakeReq({ [FILTER_PARAM]: treeParam([{ id: "c", field: "collaborators", op: "is_none_of", value: [A, B] }]) }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(rpcCalls).toEqual([["leads_for_tenant_with_collaborator_filter", { p_tenant: "tenant-1", p_exclude_ids: [A, B] }, { count: "exact" }]]);
    expect(JSON.stringify(chainCalls)).not.toContain("lead_collaborators");
    expect(body.meta.total).toBe(42);
  });

  it("branch manager: the filtered visibility RPC on the USER client (same visibility as before), exclude list passed", async () => {
    authenticateRequestMock.mockResolvedValue(
      authFixture({ userId: "user-1", branchId: "branch-1", branchMemberIds: ["u1"], permissions: permissions({ leadScope: "team" }) }),
    );
    const rpcCalls: RpcCall[] = [];
    const chainCalls: Call[] = [];
    createClientMock.mockResolvedValue({ rpc: recordingRpc(rpcCalls, chainCalls) });
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));

    const { GET } = await import("./route");
    const res = await GET(fakeReq({ [FILTER_PARAM]: treeParam([{ id: "c", field: "collaborators", op: "is_none_of", value: [A] }]) }));

    expect(res.status).toBe(200);
    expect(rpcCalls).toEqual([
      ["leads_visible_to_user_with_collaborator_filter", { p_tenant: "tenant-1", p_scope: "branch", p_branch_id: "branch-1", p_exclude_ids: [A] }, { count: "exact" }],
    ]);
    expect(JSON.stringify(chainCalls)).not.toContain("lead_collaborators");
  });

  it("counselor (own scope): the filtered visibility RPC with p_scope 'own' and their own userId", async () => {
    authenticateRequestMock.mockResolvedValue(authFixture({ userId: "user-1", permissions: permissions({ leadScope: "own" }) }));
    const rpcCalls: RpcCall[] = [];
    createClientMock.mockResolvedValue({ rpc: recordingRpc(rpcCalls, []) });
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));

    const { GET } = await import("./route");
    const res = await GET(fakeReq({ [FILTER_PARAM]: treeParam([{ id: "c", field: "collaborators", op: "is_none_of", value: [A] }]) }));

    expect(res.status).toBe(200);
    expect(rpcCalls[0][0]).toBe("leads_visible_to_user_with_collaborator_filter");
    expect(rpcCalls[0][1]).toMatchObject({ p_tenant: "tenant-1", p_user: "user-1", p_scope: "own", p_exclude_ids: [A] });
  });

  it("is none of + is any of together: both lists reach SQL (the any_of is not left behind as an embed)", async () => {
    authenticateRequestMock.mockResolvedValue(authFixture({ userId: "admin-1", role: "owner", permissions: permissions({ leadScope: "all" }) }));
    const rpcCalls: RpcCall[] = [];
    const chainCalls: Call[] = [];
    createServiceClientMock.mockResolvedValue({ rpc: recordingRpc(rpcCalls, chainCalls), from: () => { throw new Error("no direct read"); } });

    const { GET } = await import("./route");
    const res = await GET(fakeReq({ [FILTER_PARAM]: treeParam([
      { id: "a", field: "collaborators", op: "is_any_of", value: [A] },
      { id: "c", field: "collaborators", op: "is_none_of", value: [B] },
    ]) }));

    expect(res.status).toBe(200);
    expect(rpcCalls[0][1]).toEqual({ p_tenant: "tenant-1", p_include_ids: [A], p_exclude_ids: [B] });
    expect(JSON.stringify(chainCalls)).not.toContain("lead_collaborators");
  });

  it("other filters still apply on top of the SQL function (status here)", async () => {
    authenticateRequestMock.mockResolvedValue(authFixture({ userId: "admin-1", role: "owner", permissions: permissions({ leadScope: "all" }) }));
    const chainCalls: Call[] = [];
    createServiceClientMock.mockResolvedValue({ rpc: recordingRpc([], chainCalls), from: () => { throw new Error("no direct read"); } });

    const { GET } = await import("./route");
    const res = await GET(fakeReq({ [FILTER_PARAM]: treeParam([
      { id: "s", field: "status", op: "is", value: "contacted" },
      { id: "c", field: "collaborators", op: "is_none_of", value: [A] },
    ]) }));

    expect(res.status).toBe(200);
    expect(JSON.stringify(chainCalls)).toContain("contacted");
  });

  it("a shape that can't be lifted (inside an OR tree) is a clean 422 — never a silently wrong list", async () => {
    authenticateRequestMock.mockResolvedValue(authFixture({ userId: "admin-1", role: "owner", permissions: permissions({ leadScope: "all" }) }));
    createServiceClientMock.mockResolvedValue({ rpc: () => { throw new Error("must not run"); }, from: () => { throw new Error("must not run"); } });

    const { GET } = await import("./route");
    const res = await GET(fakeReq({ [FILTER_PARAM]: treeParam([
      { id: "c", field: "collaborators", op: "is_none_of", value: [A] },
      { id: "s", field: "status", op: "is", value: "new" },
    ], "or") }));

    expect(res.status).toBe(422);
  });

  it("a malformed uuid in the exclude list is a clean 422", async () => {
    authenticateRequestMock.mockResolvedValue(authFixture({ userId: "admin-1", role: "owner", permissions: permissions({ leadScope: "all" }) }));
    createServiceClientMock.mockResolvedValue({ rpc: () => { throw new Error("must not run"); }, from: () => { throw new Error("must not run"); } });

    const { GET } = await import("./route");
    const res = await GET(fakeReq({ [FILTER_PARAM]: treeParam([{ id: "c", field: "collaborators", op: "is_none_of", value: ["not-a-uuid"] }]) }));

    expect(res.status).toBe(422);
  });

  it("without an exclusion, owner/admin still reads leads directly (the existing path is untouched)", async () => {
    authenticateRequestMock.mockResolvedValue(authFixture({ userId: "admin-1", role: "owner", permissions: permissions({ leadScope: "all" }) }));
    const leadsCalls: Call[] = [];
    createServiceClientMock.mockResolvedValue({ ...fakeDb({ leadsCalls }), rpc: () => { throw new Error("no rpc without an exclusion"); } });

    const { GET } = await import("./route");
    const res = await GET(fakeReq({ [FILTER_PARAM]: treeParam([{ id: "a", field: "collaborators", op: "is_any_of", value: [A] }]) }));

    expect(res.status).toBe(200);
    expect(leadsCalls.some(([m, a]) => m === "select" && String(a[0]).includes("lead_collaborators!inner(user_id)"))).toBe(true);
  });

  it("facet counts keep the exclusion: every per-person count runs over the same SQL function", async () => {
    authenticateRequestMock.mockResolvedValue(authFixture({ userId: "admin-1", role: "owner", permissions: permissions({ leadScope: "all" }) }));
    const rpcCalls: RpcCall[] = [];
    createServiceClientMock.mockResolvedValue({
      from: (table: string) => {
        if (table === "tenant_users") {
          return { select: () => ({ eq: () => Promise.resolve({ data: [{ user_id: "u1" }], error: null }) }) };
        }
        throw new Error(`unexpected direct read of ${table}`);
      },
      rpc: (name: string, params: unknown, opts: unknown) => {
        rpcCalls.push([name, params, opts]);
        const chain: Record<string, unknown> = {};
        for (const m of ["select", "is", "not", "eq", "in", "or", "order"]) chain[m] = () => chain;
        chain.range = () => Promise.resolve({ data: [], error: null, count: 3 });
        chain.then = (resolve: (v: { data: null; error: null; count: number }) => void) => resolve({ data: null, error: null, count: 3 });
        return chain;
      },
    });

    const { GET } = await import("./route");
    const res = await GET(fakeReq({
      facets: "assignee",
      [FILTER_PARAM]: treeParam([{ id: "c", field: "collaborators", op: "is_none_of", value: [A] }]),
    }));

    expect(res.status).toBe(200);
    expect(rpcCalls.length).toBeGreaterThan(0);
    for (const [name, params] of rpcCalls) {
      expect(name).toBe("leads_for_tenant_with_collaborator_filter");
      expect(params).toMatchObject({ p_tenant: "tenant-1", p_exclude_ids: [A] });
    }
  });
  // Found by the Nov 2026 stage smoke test: Collaborators "is not empty" returned 503 "Failed to fetch leads" for a branch
  // manager. As an `!inner` embed it ran over the leads_visible_to_user() RPC, where PostgREST resolves an embedded filter
  // against `pgrst_call` (42703). It now reads the mig 210 counter (collaborator_count > 0): a plain column filter, no embed.
  it("branch manager + Collaborators is_not_empty: counter filter on the RPC base — NO embed select, no referencedTable", async () => {
    authenticateRequestMock.mockResolvedValue(
      authFixture({ userId: "user-1", branchId: "branch-1", branchMemberIds: ["u1"], permissions: permissions({ leadScope: "team" }) }),
    );
    const rpcCalls: RpcCall[] = [];
    const chainCalls: Call[] = [];
    createClientMock.mockResolvedValue({ rpc: recordingRpc(rpcCalls, chainCalls, 9) });
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));

    const { GET } = await import("./route");
    const res = await GET(fakeReq({ [FILTER_PARAM]: treeParam([{ id: "n", field: "collaborators", op: "is_not_empty" }]) }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.meta.total).toBe(9);
    expect(rpcCalls).toHaveLength(1);
    expect(rpcCalls[0][0]).toBe("leads_visible_to_user"); // the ordinary visibility function — unchanged
    expect(JSON.stringify(chainCalls)).not.toContain("lead_collaborators");
    expect(chainCalls.some(([m, a]) => m === "or" && JSON.stringify(a).includes("collaborator_count.gt.0"))).toBe(true);
    // no `{ referencedTable }` option on any .or() — that is what 503'd over the RPC base
    expect(chainCalls.filter(([m]) => m === "or").every(([, a]) => !JSON.stringify(a).includes("referencedTable"))).toBe(true);
  });

  it("counselor (own scope) + Collaborators is_not_empty: same counter filter, p_scope 'own'", async () => {
    authenticateRequestMock.mockResolvedValue(authFixture({ userId: "user-1", permissions: permissions({ leadScope: "own" }) }));
    const rpcCalls: RpcCall[] = [];
    const chainCalls: Call[] = [];
    createClientMock.mockResolvedValue({ rpc: recordingRpc(rpcCalls, chainCalls) });
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));

    const { GET } = await import("./route");
    const res = await GET(fakeReq({ [FILTER_PARAM]: treeParam([{ id: "n", field: "collaborators", op: "is_not_empty" }]) }));

    expect(res.status).toBe(200);
    expect(rpcCalls[0][1]).toMatchObject({ p_scope: "own", p_user: "user-1" });
    expect(JSON.stringify(chainCalls)).not.toContain("lead_collaborators");
    expect(chainCalls.some(([m, a]) => m === "or" && JSON.stringify(a).includes("collaborator_count.gt.0"))).toBe(true);
  });

  it("owner/admin + Collaborators is_not_empty: counter filter on the plain leads read — no embed select any more", async () => {
    authenticateRequestMock.mockResolvedValue(authFixture({ userId: "admin-1", role: "owner", permissions: permissions({ leadScope: "all" }) }));
    const leadsCalls: Call[] = [];
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls }));

    const { GET } = await import("./route");
    const res = await GET(fakeReq({ [FILTER_PARAM]: treeParam([{ id: "n", field: "collaborators", op: "is_not_empty" }]) }));

    expect(res.status).toBe(200);
    expect(JSON.stringify(leadsCalls)).not.toContain("lead_collaborators");
    expect(leadsCalls.some(([m, a]) => m === "or" && JSON.stringify(a).includes("collaborator_count.gt.0"))).toBe(true);
  });

  it("is_not_empty + is none of together (branch manager): 'has some collaborator, but none of X' — SQL exclusion + counter filter", async () => {
    authenticateRequestMock.mockResolvedValue(
      authFixture({ userId: "user-1", branchId: "branch-1", branchMemberIds: ["u1"], permissions: permissions({ leadScope: "team" }) }),
    );
    const rpcCalls: RpcCall[] = [];
    const chainCalls: Call[] = [];
    createClientMock.mockResolvedValue({ rpc: recordingRpc(rpcCalls, chainCalls) });
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));

    const { GET } = await import("./route");
    const res = await GET(fakeReq({ [FILTER_PARAM]: treeParam([
      { id: "n", field: "collaborators", op: "is_not_empty" },
      { id: "c", field: "collaborators", op: "is_none_of", value: [A] },
    ]) }));

    expect(res.status).toBe(200);
    expect(rpcCalls[0][0]).toBe("leads_visible_to_user_with_collaborator_filter");
    expect(rpcCalls[0][1]).toMatchObject({ p_exclude_ids: [A] });
    expect(chainCalls.some(([m, a]) => m === "or" && JSON.stringify(a).includes("collaborator_count.gt.0"))).toBe(true);
    expect(JSON.stringify(chainCalls)).not.toContain("lead_collaborators");
  });
});

// --- EDGEX-288: the Leads Board sends ?status=<column> next to ?f=; the route used to drop it ---
describe("GET /api/v1/leads — ?status= next to ?f= (EDGEX-288: every Board column showed the same leads)", () => {
  const hits = (calls: Call[], word: string) => calls.filter(([, a]) => JSON.stringify(a).includes(word)).length;
  const tagTree = () => encodedTreeFor({ tag: "vip" });
  const orTree = () =>
    encodeFilterTree({
      conjunction: "or" as const,
      conditions: [
        { id: "c1", field: "status", op: "is" as const, value: "new" },
        { id: "c2", field: "status", op: "is" as const, value: "rejected" },
      ],
    });
  const run = async (params: Record<string, string>) => {
    const calls: Call[] = [];
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: calls }));
    const { GET } = await import("./route");
    const res = await GET(fakeReq(params));
    expect(res.status).toBe(200);
    return calls;
  };

  beforeEach(() => {
    authenticateRequestMock.mockReset();
    createServiceClientMock.mockReset();
    createClientMock.mockReset();
    getFeatureAccessMock.mockReset();
    branchMemberIdsMock.mockReset();
    getFeatureAccessMock.mockReturnValue(false);
    branchMemberIdsMock.mockResolvedValue([]);
    createClientMock.mockResolvedValue(fakeUserClient([]));
    authenticateRequestMock.mockResolvedValue(
      authFixture({ userId: "admin-1", role: "owner", permissions: permissions({ leadScope: "all" }) }),
    );
  });

  it("?f= + ?status=contacted: the status condition reaches the query", async () => {
    const withStatus = await run({ [FILTER_PARAM]: tagTree(), status: "contacted" });
    const without = await run({ [FILTER_PARAM]: tagTree() });
    expect(hits(without, "contacted")).toBe(0);
    expect(hits(withStatus, "contacted")).toBeGreaterThan(0);
  });

  it("?f= OR tree + ?status=: the status is ANDed on its own, not folded into the OR group", async () => {
    const calls = await run({ [FILTER_PARAM]: orTree(), status: "contacted" });
    const orCalls = calls.filter(([m]) => m === "or").map(([, a]) => String(a[0]));
    expect(orCalls.some((c) => c.includes("status.eq.new") && c.includes("status.eq.rejected") && !c.includes("contacted"))).toBe(true);
    expect(hits(calls, "contacted")).toBeGreaterThan(0);
  });

  it("?f= + ?status= + ?search=: all three apply, each once", async () => {
    const base = await run({ [FILTER_PARAM]: tagTree(), search: "akash" });
    const calls = await run({ [FILTER_PARAM]: tagTree(), status: "contacted", search: "akash" });
    expect(hits(calls, "akash")).toBe(hits(base, "akash"));
    expect(hits(calls, "akash")).toBeGreaterThan(0);
    expect(hits(calls, "vip")).toBe(hits(base, "vip"));
    const statusOnly = await run({ [FILTER_PARAM]: tagTree(), status: "contacted" });
    expect(hits(calls, "contacted")).toBe(hits(statusOnly, "contacted"));
  });

  it("?status=all with ?f= adds no status condition; ?status= without ?f= is applied exactly once", async () => {
    const all = await run({ [FILTER_PARAM]: tagTree(), status: "all" });
    expect(JSON.stringify(all)).toEqual(JSON.stringify(await run({ [FILTER_PARAM]: tagTree() })));
    const legacy = await run({ status: "contacted" });
    const viaF = await run({ [FILTER_PARAM]: encodedTreeFor({ status: "contacted" }) });
    expect(hits(legacy, "contacted")).toBe(hits(viaF, "contacted")); // once either way
    expect(hits(legacy, "contacted")).toBeGreaterThan(0);
  });

  // Today a branch/own Collaborators filter reaches SQL as p_collaborator_ids, so the §COUNT-SPLIT head call is not
  // issued for it; the status must be on the data call and on EVERY head:true call, should one ever be made.
  it("?f= + ?status= with a branch-scoped Collaborators filter: the data call (and any split count) carry the status", async () => {
    const COLLAB = "11111111-1111-1111-1111-111111111111";
    const chains: { head: boolean; calls: [string, unknown[]][] }[] = [];
    authenticateRequestMock.mockResolvedValue(
      authFixture({ userId: "user-1", branchId: "branch-1", branchMemberIds: ["u1"], permissions: permissions({ leadScope: "team" }) }),
    );
    createClientMock.mockResolvedValue({
      rpc: (_name: string, _params: unknown, opts?: { head?: boolean }) => {
        const rec = { head: !!opts?.head, calls: [] as [string, unknown[]][] };
        chains.push(rec);
        const chain: unknown = new Proxy({}, {
          get: (_t, prop: string) =>
            prop === "then"
              ? (resolve: (v: unknown) => void) => resolve({ data: [], error: null, count: 0 })
              : (...args: unknown[]) => { rec.calls.push([prop, args]); return chain; },
        });
        return chain;
      },
    });
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ [FILTER_PARAM]: encodedTreeFor({ collaborators: COLLAB }), status: "contacted", count: "1" }));
    expect(res.status).toBe(200);
    const withStatus = (c: { calls: [string, unknown[]][] }) => JSON.stringify(c.calls).includes("contacted");
    expect(chains.filter((c) => !c.head).some(withStatus)).toBe(true);
    expect(chains.filter((c) => c.head).every(withStatus)).toBe(true);
  });

  describe("aggregate-backed facets", () => {
    const aggRun = async (params: Record<string, string>) => {
      const rpcCalls: [string, Record<string, unknown>][] = [];
      createClientMock.mockResolvedValue({
        rpc: (name: string, p: Record<string, unknown>) => {
          rpcCalls.push([name, p]);
          return Promise.resolve({ data: [], error: null });
        },
      });
      createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: [] }));
      const { GET } = await import("./route");
      const res = await GET(fakeReq({ facets: "source", ...params }));
      expect(res.status).toBe(200);
      return { rpcCalls: rpcCalls.filter(([n]) => n === "lead_aggregates"), body: await res.json() };
    };
    it("?f= (no status in it) + ?status=: the status is passed to lead_aggregates", async () => {
      const { rpcCalls } = await aggRun({ [FILTER_PARAM]: tagTree(), status: "contacted" });
      expect(rpcCalls).toHaveLength(1);
      expect(rpcCalls[0][1]).toMatchObject({ p_status_eq: "contacted" });
    });
    it("the tree's own status differs from ?status=: no number, lead_aggregates not called; same status still counts", async () => {
      const differ = await aggRun({ [FILTER_PARAM]: encodedTreeFor({ status: "new" }), status: "contacted" });
      expect(differ.rpcCalls).toHaveLength(0);
      expect(differ.body.data).toEqual({ facet: "source", options: [], counts: null });
      const same = await aggRun({ [FILTER_PARAM]: encodedTreeFor({ status: "contacted" }), status: "contacted" });
      expect(same.rpcCalls).toHaveLength(1);
    });
  });
});

describe("GET /api/v1/leads?contacts=1 — the Contacts page (EDGEX-332)", () => {
  const run = async (auth: Partial<AuthContext>) => {
    const calls: Call[] = [];
    authenticateRequestMock.mockResolvedValue(authFixture({ industryId: "education_consultancy", ...auth }));
    getFeatureAccessMock.mockImplementation((_industry: string, feature: string) => feature === "contacts");
    createServiceClientMock.mockResolvedValue(fakeDb({ leadsCalls: calls }));
    createClientMock.mockResolvedValue(fakeUserClient([]));
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ contacts: "1" }));
    return { status: res.status, calls };
  };

  it("lists only contacts, and a non-admin only their own branch, whatever their lead scope", async () => {
    const { status, calls } = await run({ branchId: "branch-1" });
    expect(status).toBe(200);
    expect(calls).toContainEqual(["contains", ["tags", ["other"]]]);
    expect(calls).toContainEqual(["eq", ["branch_id", "branch-1"]]);
    expect(calls).not.toContainEqual(["not", ["tags", "cs", '{"other"}']]);
    expect(calls.filter(([m, a]) => m === "eq" && a[0] === "assigned_to")).toEqual([]);
  });

  it("shows an admin every branch", async () => {
    const { calls } = await run({ role: "admin", branchId: "branch-1", permissions: permissions({ baseTier: "admin", leadScope: "all" }) });
    expect(calls).toContainEqual(["contains", ["tags", ["other"]]]);
    expect(calls.filter(([m, a]) => m === "eq" && a[0] === "branch_id")).toEqual([]);
  });

  it("refuses a non-admin with no branch", async () => {
    expect((await run({})).status).toBe(403);
  });
});
