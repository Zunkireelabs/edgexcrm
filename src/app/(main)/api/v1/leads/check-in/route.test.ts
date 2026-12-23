// EDGEX-307: the search returns full phone and email from any branch, so it is for front desk only.
import { describe, it, expect, vi } from "vitest";
import type { NextRequest } from "next/server";

const createServiceClient = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api/auth", () => ({
  authenticateRequest: async () => ({ tenantId: "t1", industryId: "education_consultancy", positionSlug: "counselor", permissions: { baseTier: "member" } }),
}));
vi.mock("@/industries/_loader", () => ({ getFeatureAccess: () => true }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient }));
vi.mock("@/lib/supabase/queries", () => ({ getTeamMembers: async () => [] }));

import { GET } from "./route";

describe("GET /api/v1/leads/check-in", () => {
  it("is refused for someone who isn't front desk, before any lookup", async () => {
    const res = await GET({ nextUrl: new URL("http://x/?q=9841") } as unknown as NextRequest);
    expect(res.status).toBe(403);
    expect(createServiceClient).not.toHaveBeenCalled();
  });
});
