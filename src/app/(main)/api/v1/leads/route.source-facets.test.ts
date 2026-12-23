import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/industries/_shared/features/outreach/lib/stage-auto-enroll", () => ({
  onLeadsEnteredStageSafe: vi.fn(async () => ({ stopped: 0, runsCreated: 0, leadsQueued: 0 })),
}));
import type { NextRequest } from "next/server";
import type { AuthContext } from "@/lib/api/auth";
import type { ResolvedPermissions } from "@/lib/api/permissions";
import { encodeFilterTree, FILTER_PARAM } from "@/lib/filters/serialize";

// EDGEX-204: ?facets=channel,account,campaign (+ the category fallback) are counted with the list's OWN query, one head:true
// count per candidate value. Non-DB: every client is a double.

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

/**
 * `leads` double. Discovery = select(<column>).eq().is().not().order().limit() -> resolves the recent rows.
 * Count = the list's own chain awaited directly -> resolves { count: countFor(calls) }.
 */
function db(opts: { recent: Record<string, string | null>[]; countFor: (calls: Call[]) => number; optionValues?: Record<string, string[]> }) {
  const countChains: Call[][] = [];
  const discoveryColumns: string[] = [];
  return {
    countChains,
    discoveryColumns,
    from: (table: string) => {
      if (table === "tenants") {
        return { select: () => ({ eq: () => ({ single: () => Promise.resolve({ data: { config: null } }), maybeSingle: () => Promise.resolve({ data: { timezone: null } }) }) }) };
      }
      if (table === "lead_source_options") {
        let kind = "";
        const chain: Record<string, unknown> = {
          select: () => chain,
          eq: (col: string, v: string) => {
            if (col === "kind") kind = v;
            return col === "kind" ? Promise.resolve({ data: (opts.optionValues?.[kind] ?? []).map((value) => ({ value })), error: null }) : chain;
          },
        };
        return chain;
      }
      if (table === "leads") {
        const calls: Call[] = [];
        const record = (m: string) => (...args: unknown[]) => { calls.push([m, args]); return chain; };
        const chain: Record<string, unknown> = {
          select: (...args: unknown[]) => { calls.push(["select", args]); return chain; },
          eq: record("eq"), neq: record("neq"), is: record("is"), or: record("or"), in: record("in"), not: record("not"),
          gt: record("gt"), gte: record("gte"), lt: record("lt"), lte: record("lte"), ilike: record("ilike"), contains: record("contains"),
          overlaps: record("overlaps"), order: record("order"),
          limit: () => {
            const sel = calls.find(([m]) => m === "select");
            discoveryColumns.push(String(sel?.[1][0]));
            return Promise.resolve({ data: opts.recent, error: null });
          },
          range: () => Promise.resolve({ data: [], error: null, count: 0 }),
          then: (resolve: (v: { data: null; error: null; count: number }) => void) => {
            countChains.push(calls);
            resolve({ data: null, error: null, count: opts.countFor(calls) });
          },
        };
        return chain;
      }
      throw new Error(`unexpected table ${table}`);
    },
  };
}

const mentions = (calls: Call[], needle: string) => JSON.stringify(calls).includes(needle);

beforeEach(() => {
  authenticateRequestMock.mockReset();
  createServiceClientMock.mockReset();
  createClientMock.mockReset();
  getFeatureAccessMock.mockReset();
  getFeatureAccessMock.mockReturnValue(false);
  createClientMock.mockResolvedValue({ rpc: () => Promise.reject(new Error("no rpc expected")) });
});

describe("GET /api/v1/leads?facets=channel,account,campaign (EDGEX-204)", () => {
  it("counts every candidate with the list's own query (head:true), drops zero-count values and sorts biggest first", async () => {
    authenticateRequestMock.mockResolvedValue(auth());
    const fake = db({
      recent: [
        { intake_medium: "website_form", intake_account: "Facebook page", intake_campaign: "spring" },
        { intake_medium: "website_form", intake_account: "Facebook page", intake_campaign: "spring" },
        { intake_medium: "chat", intake_account: "Instagram", intake_campaign: "fall" },
      ],
      countFor: (calls) => {
        if (mentions(calls, "website_form")) return 7;
        if (mentions(calls, "chat")) return 2;
        if (mentions(calls, "Facebook page")) return 5;
        if (mentions(calls, "spring")) return 4;
        return 0;
      },
      optionValues: { channel: ["check_in"] },
    });
    createServiceClientMock.mockResolvedValue(fake);

    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "channel,account,campaign" }));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.data.facets.channel.options).toEqual([
      { name: "website_form", count: 7 },
      { name: "chat", count: 2 },
    ]);
    expect(body.data.facets.account.options).toEqual([{ name: "Facebook page", count: 5 }]);
    expect(body.data.facets.campaign.options).toEqual([{ name: "spring", count: 4 }]);
    // Counts ride the list's own scope: tenant + live leads on every count query.
    expect(fake.countChains.length).toBeGreaterThan(0);
    for (const calls of fake.countChains) {
      expect(mentions(calls, "tenant-1")).toBe(true);
      expect(calls.some(([m, a]) => m === "is" && a[0] === "deleted_at")).toBe(true);
    }
    expect(fake.discoveryColumns).toEqual(["intake_medium", "intake_account", "intake_campaign"]);
  });

  it("the default channel options are candidates even when no recent lead carries them, but are dropped at zero", async () => {
    authenticateRequestMock.mockResolvedValue(auth());
    createServiceClientMock.mockResolvedValue(
      db({ recent: [], countFor: (calls) => (mentions(calls, "dashboard") ? 3 : 0) }),
    );
    const { GET } = await import("./route");
    const body = await (await GET(fakeReq({ facets: "channel" }))).json();
    expect(body.data.facets.channel.options).toEqual([{ name: "dashboard", count: 3 }]);
  });

  it("another filter stays on the count (its own axis is swapped, the rest is kept)", async () => {
    authenticateRequestMock.mockResolvedValue(auth());
    const fake = db({ recent: [{ intake_medium: "chat" }], countFor: () => 1 });
    createServiceClientMock.mockResolvedValue(fake);
    const tree = { conjunction: "and" as const, conditions: [{ id: "c1", field: "status", op: "is_any_of" as const, value: ["contacted"] }] };
    const { GET } = await import("./route");
    await GET(fakeReq({ facets: "channel", [FILTER_PARAM]: encodeFilterTree(tree) }));
    expect(fake.countChains.length).toBeGreaterThan(0);
    for (const calls of fake.countChains) expect(mentions(calls, "contacted")).toBe(true);
  });

  it("a Channel filter on the tree does not narrow the Channel facet itself (own axis is swapped), but narrows the account facet", async () => {
    authenticateRequestMock.mockResolvedValue(auth());
    const fake = db({ recent: [{ intake_medium: "chat", intake_account: "Instagram" }], countFor: () => 1 });
    createServiceClientMock.mockResolvedValue(fake);
    const tree = { conjunction: "and" as const, conditions: [{ id: "c1", field: "source_channel", op: "is_any_of" as const, value: ["website_form"] }] };
    const { GET } = await import("./route");

    await GET(fakeReq({ facets: "channel", [FILTER_PARAM]: encodeFilterTree(tree) }));
    const channelCounts = fake.countChains.splice(0);
    const chatCount = channelCounts.find((calls) => mentions(calls, "\"chat\""));
    expect(chatCount).toBeDefined();
    expect(mentions(chatCount!, "website_form")).toBe(false); // the facet's own filter is replaced by the candidate

    await GET(fakeReq({ facets: "account", [FILTER_PARAM]: encodeFilterTree(tree) }));
    for (const calls of fake.countChains) expect(mentions(calls, "website_form")).toBe(true);
  });

  it("a top-level OR tree gives null (no number) — never a wrong count", async () => {
    authenticateRequestMock.mockResolvedValue(auth());
    createServiceClientMock.mockResolvedValue(db({ recent: [{ intake_medium: "chat" }], countFor: () => 1 }));
    const tree = {
      conjunction: "or" as const,
      conditions: [
        { id: "c1", field: "status", op: "is_any_of" as const, value: ["contacted"] },
        { id: "c2", field: "status", op: "is_any_of" as const, value: ["new"] },
      ],
    };
    const { GET } = await import("./route");
    const body = await (await GET(fakeReq({ facets: "channel", [FILTER_PARAM]: encodeFilterTree(tree) }))).json();
    expect(body.data.facets.channel).toBeNull();
  });

  it("a tenant outside education gets no number for these facets (the fields are education-only)", async () => {
    authenticateRequestMock.mockResolvedValue(auth({ industryId: "it_agency" }));
    createServiceClientMock.mockResolvedValue(db({ recent: [{ intake_medium: "chat" }], countFor: () => 1 }));
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "channel" }));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.facets.channel).toBeNull();
  });

  it("a failing count surfaces as 503 — never a half-answered facet", async () => {
    authenticateRequestMock.mockResolvedValue(auth());
    const failing = db({ recent: [{ intake_medium: "chat" }], countFor: () => 1 });
    const realFrom = failing.from;
    failing.from = (table: string) => {
      const t = realFrom(table) as Record<string, unknown>;
      if (table === "leads") t.then = (resolve: (v: unknown) => void) => resolve({ data: null, error: { message: "boom" }, count: null });
      return t;
    };
    createServiceClientMock.mockResolvedValue(failing);
    const { GET } = await import("./route");
    const res = await GET(fakeReq({ facets: "channel" }));
    expect(res.status).toBe(503);
  });

  it("Source category falls back to the list's own query when a Channel filter makes lead_aggregates() unusable", async () => {
    authenticateRequestMock.mockResolvedValue(auth());
    const fake = db({
      recent: [{ intake_source: "referral" }, { intake_source: "website" }],
      countFor: (calls) => (mentions(calls, "referral") ? 9 : mentions(calls, "website") ? 3 : 0),
    });
    createServiceClientMock.mockResolvedValue(fake);
    const tree = { conjunction: "and" as const, conditions: [{ id: "c1", field: "source_channel", op: "is_any_of" as const, value: ["chat"] }] };
    const { GET } = await import("./route");
    const body = await (await GET(fakeReq({ facets: "source,channel", [FILTER_PARAM]: encodeFilterTree(tree) }))).json();
    expect(body.data.facets.source.options).toEqual([
      { name: "referral", count: 9 },
      { name: "website", count: 3 },
    ]);
    // …and every one of those counts still carries the Channel filter.
    const sourceCounts = fake.countChains.filter((calls) => mentions(calls, "intake_source"));
    expect(sourceCounts.length).toBeGreaterThan(0);
    for (const calls of sourceCounts) expect(mentions(calls, "intake_medium")).toBe(true);
  });

  it("counselor (own scope): every count goes through the visibility RPC as scope 'own' with their user id — the same scoping as their rows", async () => {
    authenticateRequestMock.mockResolvedValue(
      auth({ userId: "counselor-1", role: "staff", permissions: permissions({ leadScope: "own", baseTier: "member" }) }),
    );
    const rpcCalls: Array<[string, Record<string, unknown>]> = [];
    createClientMock.mockResolvedValue({
      rpc: (name: string, params: Record<string, unknown>) => {
        rpcCalls.push([name, params]);
        const chain: Record<string, unknown> = {
          select: () => chain, is: () => chain, not: () => chain, eq: () => chain, in: () => chain, or: () => chain, neq: () => chain,
          then: (resolve: (v: { data: null; error: null; count: number }) => void) => resolve({ data: null, error: null, count: 2 }),
        };
        return chain;
      },
    });
    // The service client only names candidates (discovery); it never produces a number.
    createServiceClientMock.mockResolvedValue(db({ recent: [{ intake_medium: "chat" }], countFor: () => 999 }));

    const { GET } = await import("./route");
    const body = await (await GET(fakeReq({ facets: "channel" }))).json();

    expect(body.data.facets.channel.options.length).toBeGreaterThan(0);
    for (const o of body.data.facets.channel.options) expect(o.count).toBe(2); // from the scoped RPC, never the service client's 999
    expect(rpcCalls.length).toBeGreaterThan(0);
    for (const [name, params] of rpcCalls) {
      expect(name).toBe("leads_visible_to_user");
      expect(params).toMatchObject({ p_scope: "own", p_user: "counselor-1" });
    }
  });
});
