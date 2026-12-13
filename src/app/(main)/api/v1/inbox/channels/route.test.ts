import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";

// GET /api/v1/inbox/channels — not admin-gated, so it must never leak the
// shared META_WEBHOOK_VERIFY_TOKEN to any authenticated user.

const auth = vi.hoisted(() => ({
  current: null as Record<string, unknown> | null,
}));

vi.mock("@/lib/api/auth", () => ({
  authenticateRequest: vi.fn(async () => auth.current),
  requireAdmin: (a: { role: string }) => a.role === "owner" || a.role === "admin",
}));

const channelRows = vi.hoisted(() => ({
  current: [
    {
      id: "chan-1",
      provider: "whatsapp",
      external_account_id: "123",
      display_name: "Main",
      status: "active",
      access_token: "encrypted-blob",
      webhook_verify_token_hash: "hash",
      created_at: "2026-10-01T00:00:00Z",
      updated_at: "2026-10-02T00:00:00Z",
    },
  ] as Record<string, unknown>[],
}));

const db = vi.hoisted(() => ({ fake: null as unknown as { db: unknown; tables: Record<string, Record<string, unknown>[]>; calls: unknown[] } }));
vi.mock("@/lib/supabase/scoped", () => ({ scopedClient: vi.fn(async () => db.fake.db) }));
vi.mock("@/lib/inbox/crypto", () => ({ encryptToken: (t: string) => `encrypted:${t}` }));

import { GET, POST } from "./route";

beforeEach(() => {
  auth.current = {
    userId: "u-1",
    email: "viewer@tenant.com",
    tenantId: "tenant-A",
    role: "viewer",
    industryId: "it_agency",
  };
  process.env.META_WEBHOOK_VERIFY_TOKEN = "super-secret-verify-token";
  db.fake = fakeSupabase({ inbox_channels: channelRows.current });
});

describe("GET /api/v1/inbox/channels", () => {
  it("never includes verify_token — this route authenticates but does not admin-gate", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = await res.json();
    const json = JSON.stringify(body);
    expect(json).not.toContain("verify_token");
    expect(json).not.toContain("super-secret-verify-token");
  });

  it("reports whether the token is set without exposing it", async () => {
    const res = await GET();
    const body = await res.json();
    expect(body.data[0]).toMatchObject({ id: "chan-1", access_token_set: true });
    expect(body.data[0].access_token).toBeUndefined();
  });
});

// EDGEX-264: connecting checks the details with Meta first (read-only) and never hands out the verify token.
describe("POST /api/v1/inbox/channels", () => {
  const body = { provider: "whatsapp", external_account_id: "555", access_token: "EAA-token", display_name: "Admissions", waba_id: "777" };
  const post = (b: Record<string, unknown> = body) => POST({ json: async () => b } as never);

  function stubMeta(phone: { status: number; body: unknown }, apps: unknown = { data: [{ whatsapp_business_api_data: { name: "EdgeX" } }] }) {
    const fetchMock = vi.fn(async (url: string) => {
      const r = url.includes("subscribed_apps") ? { status: 200, body: apps } : phone;
      return { ok: r.status < 300, status: r.status, text: async () => JSON.stringify(r.body) };
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  beforeEach(() => {
    auth.current = { ...auth.current, role: "admin" };
    db.fake = fakeSupabase({ inbox_channels: [] });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("a bad token (190) → validation error with the plain reason, nothing inserted", async () => {
    stubMeta({ status: 401, body: { error: { code: 190, message: "Invalid OAuth access token" } } });
    const res = await post();
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.error.details.access_token[0]).toMatch(/access token is expired or invalid/);
    expect(db.fake.tables.inbox_channels).toHaveLength(0);
  });

  it("a bad phone number ID (100) → validation error on that field, nothing inserted", async () => {
    stubMeta({ status: 400, body: { error: { code: 100, message: "Unsupported get request" } } });
    const res = await post();
    expect(res.status).toBe(422);
    expect((await res.json()).error.details.external_account_id).toBeDefined();
    expect(db.fake.tables.inbox_channels).toHaveLength(0);
  });

  it("success → saved active with meta.waba_id + meta.health; the response has no verify_token", async () => {
    const fetchMock = stubMeta({ status: 200, body: { display_phone_number: "+977 1", verified_name: "Admizz", status: "CONNECTED", quality_rating: "GREEN", name_status: "APPROVED", code_verification_status: "VERIFIED" } });
    const res = await post();
    expect(res.status).toBe(201);
    const text = JSON.stringify(await res.json());
    expect(text).not.toContain("verify_token");
    expect(text).not.toContain("super-secret-verify-token");
    expect(text).not.toContain("EAA-token");
    const row = db.fake.tables.inbox_channels[0];
    expect(row).toMatchObject({ status: "active", access_token: "encrypted:EAA-token" });
    expect(row.meta).toMatchObject({ waba_id: "777", health: { ok: true, connected: true, subscribed_apps: ["EdgeX"], verified_name: "Admizz" } });
    // Only GETs: the check never changes anything on Meta's side.
    expect(fetchMock.mock.calls.every((c) => !(c as unknown[])[1] || !("method" in ((c as unknown[])[1] as object)))).toBe(true);
  });

  it("Meta unreachable → still connects (as before) with the reason in meta.health", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("offline")));
    const res = await post({ ...body, waba_id: undefined });
    expect(res.status).toBe(201);
    expect(db.fake.tables.inbox_channels[0].meta).toMatchObject({ health: { ok: false, last_error: expect.stringMatching(/Couldn't reach WhatsApp/) } });
  });

  it("a non-numeric waba_id is refused before calling Meta", async () => {
    const fetchMock = stubMeta({ status: 200, body: {} });
    const res = await post({ ...body, waba_id: "abc" });
    expect(res.status).toBe(422);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("GET exposes waba_id and health per channel, never the token", async () => {
    db.fake = fakeSupabase({ inbox_channels: [{ ...channelRows.current[0], meta: { waba_id: "777", health: { ok: true } } }] });
    const json = await (await GET()).json();
    expect(json.data[0]).toMatchObject({ waba_id: "777", health: { ok: true } });
    expect(JSON.stringify(json)).not.toContain("encrypted-blob");
  });
});
