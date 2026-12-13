import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";

// EDGEX-264: POST /inbox/channels/[id]/verify — admin-only, read-only check (+ optional register).
// Saves only meta.health, never changes status, never returns the token, never logs or returns the PIN.

const h = vi.hoisted(() => ({
  auth: null as Record<string, unknown> | null,
  fake: null as unknown as ReturnType<typeof import("@/test/fake-supabase").fakeSupabase>,
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/api/auth", () => ({
  authenticateRequest: vi.fn(async () => h.auth),
  requireAdmin: (a: { role: string }) => a.role === "owner" || a.role === "admin",
}));
// The scoped client only sees this tenant's rows (here: tenant t1's).
vi.mock("@/lib/supabase/scoped", () => ({
  scopedClient: vi.fn(async (a: { tenantId: string }) => {
    const inner = h.fake.db;
    return { from: (t: string) => inner.from(t).eq("tenant_id", a.tenantId) };
  }),
}));
vi.mock("@/lib/inbox/crypto", () => ({ decryptToken: () => "PLAIN-TOKEN" }));
vi.mock("@/lib/logger", () => ({ createRequestLogger: () => h.log, logger: h.log }));

import { POST } from "./route";

const CHANNEL = { id: "ch1", tenant_id: "t1", provider: "whatsapp", external_account_id: "555", status: "active", access_token: "enc", meta: { waba_id: "777", keep: "me" } };
const call = (body: unknown = {}, id = "ch1") => POST({ json: async () => body } as never, { params: Promise.resolve({ id }) });

function stubMeta(handler: (url: string, init?: RequestInit) => { status: number; body: unknown }) {
  const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
    const r = handler(url, init);
    return { ok: r.status < 300, status: r.status, text: async () => JSON.stringify(r.body) };
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const healthy = (url: string) =>
  url.includes("subscribed_apps")
    ? { status: 200, body: { data: [{ name: "EdgeX" }] } }
    : url.includes("/register")
      ? { status: 200, body: { success: true } }
      : { status: 200, body: { display_phone_number: "+977 1", verified_name: "Admizz", status: "CONNECTED", quality_rating: "GREEN" } };

beforeEach(() => {
  h.auth = { userId: "u1", tenantId: "t1", role: "admin" };
  h.fake = fakeSupabase({ inbox_channels: [{ ...CHANNEL, meta: { ...CHANNEL.meta } }, { ...CHANNEL, id: "ch-other", tenant_id: "t2" }] });
  Object.values(h.log).forEach((f) => f.mockReset());
});
afterEach(() => vi.unstubAllGlobals());

describe("POST /inbox/channels/[id]/verify", () => {
  it("non-admin → 403, Meta never called", async () => {
    h.auth = { ...h.auth, role: "counselor" };
    const fetchMock = stubMeta(healthy);
    expect((await call()).status).toBe(403);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("another tenant's channel → 404", async () => {
    const fetchMock = stubMeta(healthy);
    expect((await call({}, "ch-other")).status).toBe(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("healthy → 200 with the health; meta keys merged (waba_id, keep stay); token never returned", async () => {
    stubMeta(healthy);
    const res = await call();
    expect(res.status).toBe(200);
    const text = JSON.stringify(await res.json());
    expect(text).not.toContain("PLAIN-TOKEN");
    expect(text).not.toContain("enc");
    const row = h.fake.tables.inbox_channels[0];
    expect(row.meta).toMatchObject({ waba_id: "777", keep: "me", health: { ok: true, connected: true, subscribed_apps: ["EdgeX"] } });
  });

  it("Meta 190 → last_error in plain words, status unchanged", async () => {
    stubMeta(() => ({ status: 401, body: { error: { code: 190, message: "Invalid OAuth access token" } } }));
    const res = await call();
    expect(res.status).toBe(200);
    expect((await res.json()).data.last_error).toMatch(/access token is expired or invalid/);
    expect(h.fake.tables.inbox_channels[0].status).toBe("active");
    const updates = h.fake.calls.filter((c) => c.op === "update");
    expect(updates.every((u) => Object.keys(u.payload as object).join() === "meta")).toBe(true);
  });

  it("register: posts the PIN to Meta, then checks; the PIN is never in the response, the stored row or any log", async () => {
    const fetchMock = stubMeta(healthy);
    const res = await call({ register: { pin: "482913" } });
    expect(res.status).toBe(200);
    const registerCall = fetchMock.mock.calls.find((c) => String(c[0]).endsWith("/555/register"))!;
    expect(JSON.parse((registerCall[1] as RequestInit).body as string)).toEqual({ messaging_product: "whatsapp", pin: "482913" });
    expect(fetchMock.mock.calls.length).toBeGreaterThan(1); // the check ran after it

    expect(JSON.stringify(await res.json())).not.toContain("482913");
    expect(JSON.stringify(h.fake.tables)).not.toContain("482913");
    const logged = JSON.stringify(Object.values(h.log).map((f) => f.mock.calls));
    expect(logged).not.toContain("482913");
  });

  it("a failed register still runs the check and reports why, without the PIN", async () => {
    stubMeta((url) => (url.includes("/register") ? { status: 400, body: { error: { code: 133016, message: "x" } } } : healthy(url)));
    const res = await call({ register: { pin: "482913" } });
    const json = await res.json();
    expect(json.data.last_error).toMatch(/Too many registration attempts/);
    expect(JSON.stringify(json)).not.toContain("482913");
    expect(JSON.stringify(Object.values(h.log).map((f) => f.mock.calls))).not.toContain("482913");
  });

  it("a PIN that isn't 6 digits → 422, Meta never called", async () => {
    const fetchMock = stubMeta(healthy);
    for (const pin of ["12345", "abcdef", 123456, "1234567"]) {
      expect((await call({ register: { pin } })).status).toBe(422);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
