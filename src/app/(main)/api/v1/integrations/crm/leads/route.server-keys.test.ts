// EDGEX-307: our own creation keys are refused here before any lead is looked up.
import { describe, it, expect, vi } from "vitest";
import type { NextRequest } from "next/server";

const tables: string[] = [];
vi.mock("@/lib/api/integration-helpers", () => ({
  withIntegrationErrorBoundary: (handler: unknown) => handler,
  gateIntegrationRequest: async () => ({
    ok: true,
    ctx: {
      auth: { tenantId: "t1" },
      supabase: {
        from(table: string) {
          tables.push(table);
          const b: Record<string, unknown> = { single: async () => ({ data: null }) };
          for (const m of ["select", "eq", "is"]) b[m] = () => b;
          return b;
        },
      },
    },
  }),
  buildLookupMaps: vi.fn(),
  normalizeLead: vi.fn(),
}));
vi.mock("@/lib/api/integration-permissions", () => ({ requirePermission: () => null }));

import { POST } from "./route";

describe("POST /api/v1/integrations/crm/leads keys", () => {
  const chat = "22222222-2222-4222-8222-222222222222";
  it.each([`webchat-${chat}`, ` INBOXCHAT-${chat} `])("refuses %s", async (key) => {
    tables.length = 0;
    const res = await POST({
      json: async () => ({ first_name: "A", email: "a@example.com" }),
      headers: { get: (h: string) => (h === "idempotency-key" ? key : null) },
    } as unknown as NextRequest);
    expect(res.status).toBe(422);
    expect(tables).not.toContain("leads");
  });
});
