// EDGEX-325: what the merge window shows, and who may see it.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
let auth: Record<string, unknown> | null;
let tables: Record<string, unknown[]>;

vi.mock("@/lib/api/auth", () => ({
  authenticateRequest: async () => auth,
  requireAdmin: (a: { role: string }) => a.role === "owner" || a.role === "admin",
}));
vi.mock("@/lib/supabase/scoped", () => ({
  scopedClient: async () => ({
    from: (table: string) => {
      const q = {
        select: () => q,
        eq: () => q,
        in: () => q,
        is: () => q,
        then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: tables[table] ?? [], error: null }).then(ok),
      };
      return q;
    },
  }),
}));
vi.mock("@/lib/supabase/queries", () => ({ resolveUserNames: async () => new Map([["dik", "Dina"]]) }));

import { GET } from "./route";

const get = (query = `a=${A}&b=${B}`) => GET(new NextRequest(`http://x/api/v1/leads/merge/preview?${query}`));
const lead = (id: string, extra: object) => ({ id, list_id: null, assigned_to: null, created_at: "2026-01-01T00:00:00Z", ...extra });

beforeEach(() => {
  auth = { role: "admin", tenantId: "t", industryId: "education_consultancy" };
  tables = {
    leads: [lead(A, { list_id: "pre" }), lead(B, { list_id: "apps", assigned_to: "dik" })],
    lead_lists: [{ id: "pre", name: "Pre-qualified", slug: "pre-qualified", sort_order: 1 }, { id: "apps", name: "Applications", slug: "applications", sort_order: 4 }],
    applications: [{ lead_id: B }, { lead_id: B }],
    lead_consents: [{ lead_id: B }],
  };
});

describe("GET /api/v1/leads/merge/preview", () => {
  it("suggests the further lead and gives the same result whichever is kept", async () => {
    const { data } = await (await get()).json();
    expect(data.suggested_id).toBe(B);
    expect(data.leads[0]).toMatchObject({ stage: "Pre-qualified", assignee: null, applications: 0, consent_signed: false, result: { stage: "Applications", assignee: "Dina" } });
    expect(data.leads[1]).toMatchObject({ applications: 2, consent_signed: true, result: { stage: "Applications", assignee: "Dina" } });
  });

  it("leaves out what the industry doesn't have", async () => {
    auth = { ...auth, industryId: "general" };
    const { data } = await (await get()).json();
    for (const key of ["stage", "applications", "consent_signed"]) expect(data.leads[1]).not.toHaveProperty(key);
  });

  it("is for owners and admins only, and needs both leads", async () => {
    auth = { ...auth, role: "counselor" };
    expect((await get()).status).toBe(403);
    auth = { ...auth, role: "owner" };
    tables.leads = [tables.leads[0]];
    expect((await get()).status).toBe(404);
  });
});
