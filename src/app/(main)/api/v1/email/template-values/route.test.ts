import { describe, it, expect, vi, beforeEach } from "vitest";
import type { AuthContext } from "@/lib/api/auth";

const authMock = vi.fn();
vi.mock("@/lib/api/auth", () => ({ authenticateRequest: () => authMock() }));
vi.mock("@/industries/_loader", () => ({ getFeatureAccess: () => true }));
vi.mock("@/lib/api/permissions", () => ({ shouldRestrictToSelf: () => false }));
vi.mock("@/lib/leads/branch-membership", () => ({ shouldLeadBeVisibleToAssignee: async () => true }));
const SITA = "11111111-aaaa-4aaa-8aaa-111111111111";
vi.mock("@/lib/supabase/scoped", () => ({
  scopedClient: async () => ({
    raw: () => {
      let id = "";
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const q: any = { select: () => q, is: () => q, eq: (c: string, v: string) => (c === "user_id" && (id = v), q), maybeSingle: async () => ({ data: id === SITA ? { user_id: id } : null, error: null }), from: () => q, then: (res: (v: unknown) => unknown) => Promise.resolve({ data: [{ user_id: "user-1" }, { user_id: SITA }], error: null }).then(res) };
      return q;
    },
  }),
}));
const names: Record<string, string> = { "user-1": "Manish Sharma", [SITA]: "Sita Rai" };
vi.mock("@/lib/supabase/queries", () => ({ resolveUserNames: async (ids: string[]) => new Map(ids.filter((i) => names[i]).map((i) => [i, names[i]])) }));
vi.mock("@/lib/email/template-brand", () => ({ resolveTenantTemplateBrand: async () => ({ brand: { name: "Admizz" }, mailingAddress: null }) }));

import { GET } from "./route";
const as = (role: string) => ({ userId: "user-1", tenantId: "tenant-a", role, industryId: "education_consultancy", permissions: {} }) as unknown as AuthContext;
const get = (qs = "") => GET({ url: `http://x/api/v1/email/template-values${qs}` } as unknown as Parameters<typeof GET>[0]);

beforeEach(() => authMock.mockReset());

describe("GET /email/template-values ?sign_as (EDGEX-214)", () => {
  it("no sign_as: the logged-in user's name", async () => {
    authMock.mockResolvedValue(as("counselor"));
    expect((await (await get()).json()).data.sender.name).toBe("Manish Sharma");
  });
  it("owner + another member: that name (same checks as the send)", async () => {
    authMock.mockResolvedValue(as("owner"));
    expect((await (await get(`?sign_as=${SITA}`)).json()).data.sender.name).toBe("Sita Rai");
  });
  it("owner + self: own name; owner + unknown: 400", async () => {
    authMock.mockResolvedValue(as("owner"));
    expect((await (await get("?sign_as=user-1")).json()).data.sender.name).toBe("Manish Sharma");
    expect((await get("?sign_as=99999999-aaaa-4aaa-8aaa-999999999999")).status).toBe(400);
  });
  it("a non-owner gets 403", async () => {
    for (const role of ["admin", "counselor"]) {
      authMock.mockResolvedValue(as(role));
      expect((await get(`?sign_as=${SITA}`)).status).toBe(403);
    }
  });

  it("only the owner gets the Sign as options (active members with a name); nobody else", async () => {
    authMock.mockResolvedValue(as("owner"));
    expect((await (await get()).json()).data.sign_as_options).toEqual([{ user_id: "user-1", name: "Manish Sharma" }, { user_id: SITA, name: "Sita Rai" }]);
    for (const role of ["admin", "counselor"]) {
      authMock.mockResolvedValue(as(role));
      expect((await (await get()).json()).data.sign_as_options).toBeUndefined();
    }
  });
});
