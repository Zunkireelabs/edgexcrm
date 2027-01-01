import { describe, it, expect, vi, beforeEach } from "vitest";

// EDGEX-313: every campaigns route is owner/admin only on the server, not just on the pages.
const authMock = vi.fn();
vi.mock("@/lib/api/auth", () => ({
  authenticateRequest: authMock,
  requireAdmin: (a: { role: string }) => a.role === "owner" || a.role === "admin",
}));
vi.mock("./flag", () => ({ isBulkEmailEnabledForTenant: vi.fn().mockResolvedValue(true) }));
vi.mock("@/lib/supabase/scoped", () => ({ scopedClient: vi.fn().mockResolvedValue({}) }));

describe("requireEmailCampaignsAccess", () => {
  beforeEach(() => authMock.mockReset());

  it.each([["owner", true], ["admin", true], ["viewer", false], ["counselor", false]])("%s passes: %s", async (role, ok) => {
    authMock.mockResolvedValue({ userId: "u", tenantId: "t", role, industryId: "education_consultancy" });
    const { requireEmailCampaignsAccess } = await import("./api-guard");
    const result = await requireEmailCampaignsAccess();
    expect(result.ok).toBe(ok);
    if (!result.ok) expect(result.response.status).toBe(403);
  });
});
