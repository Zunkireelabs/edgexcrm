// EDGEX-312: unattended sends must be able to tell "could not read" from "no".
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

let answer: { data: unknown; error: { code?: string; message: string } | null };
const query = { select: () => query, eq: () => query, single: async () => answer, maybeSingle: async () => answer };
const db = { from: () => query };
vi.mock("@/lib/supabase/scoped", () => ({ scopedClientForTenant: async () => db }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: async () => db }));

import { isBulkEmailEnabledForTenant } from "./flag";
import { buildUserAuthContextStrict } from "@/lib/api/auth";
import { resolveTenantTemplateBrand } from "@/lib/email/template-brand";

beforeEach(() => vi.stubEnv("EMAIL_OUTBOUND_ENABLED", "true"));
afterEach(() => vi.unstubAllEnvs());

describe("strict reads", () => {
  it("throws on a failed read, only when asked to", async () => {
    answer = { data: null, error: { code: "08006", message: "connection lost" } };
    await expect(isBulkEmailEnabledForTenant("t")).resolves.toBe(false);
    await expect(isBulkEmailEnabledForTenant("t", { throwOnReadError: true })).rejects.toThrow("connection lost");
    await expect(buildUserAuthContextStrict("u", "t")).rejects.toThrow("connection lost");
  });

  it("keeps the default brand for one-to-one callers, and throws for a bulk send", async () => {
    answer = { data: null, error: { code: "08006", message: "connection lost" } };
    await expect(resolveTenantTemplateBrand("t")).resolves.toMatchObject({ brand: { name: "EdgeX" } });
    await expect(resolveTenantTemplateBrand("t", { throwOnReadError: true })).rejects.toThrow("connection lost");
  });

  it("treats a missing member as no access, not as a failed read", async () => {
    answer = { data: null, error: { code: "PGRST116", message: "no rows" } };
    await expect(buildUserAuthContextStrict("u", "t")).resolves.toBeNull();
  });
});
