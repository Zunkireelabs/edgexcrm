// EDGEX-307: our own creation keys are refused here before any lead is looked up.
import { describe, it, expect, vi } from "vitest";
import type { NextRequest } from "next/server";

const tables: string[] = [];
vi.mock("@/lib/api/auth", () => ({ getClientIp: () => "1.1.1.1" }));
vi.mock("@/lib/api/integration-auth", () => ({ authenticateIntegrationRequest: async () => ({ success: true, context: { tenantId: "t1", integrationKeyId: "k" } }) }));
vi.mock("@/lib/api/integration-permissions", () => ({ requirePermission: () => null }));
vi.mock("@/lib/api/rate-limit", () => ({ checkRateLimit: async () => ({ allowed: true }), INTEGRATION_LIMIT: {} }));
vi.mock("@/lib/logger", () => ({ createRequestLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }), logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: async () => ({
    from(table: string) {
      tables.push(table);
      const b: Record<string, unknown> = { single: async () => ({ data: { id: table === "tenants" ? "t1" : "f1" } }) };
      for (const m of ["select", "eq", "is"]) b[m] = () => b;
      return b;
    },
  }),
}));

import { POST } from "./route";

describe("POST /api/public/submit keys", () => {
  const chat = "22222222-2222-4222-8222-222222222222";
  it.each([`webchat-${chat}`, `inboxchat-${chat}:${chat}`, [`webchat-${chat}`]])("refuses %s", async (key) => {
    tables.length = 0;
    const res = await POST({ json: async () => ({ idempotency_key: key }), headers: new Headers() } as unknown as NextRequest, {
      params: Promise.resolve({ tenantSlug: "a", formSlug: "b" }),
    });
    expect(res.status).toBe(422);
    expect(tables).not.toContain("leads");
  });
});
