import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";

// EDGEX-273: WhatsApp template manager API — admin only, Meta's rules checked before Meta is called, no token in errors.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

const h = vi.hoisted(() => ({
  auth: null as Record<string, unknown> | null,
  fake: null as unknown as ReturnType<typeof import("@/test/fake-supabase").fakeSupabase>,
  decrypt: (() => "PLAIN-TOKEN") as (t: string) => string,
  log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock("@/lib/api/auth", () => ({
  authenticateRequest: vi.fn(async () => h.auth),
  requireAdmin: (a: { role: string }) => a.role === "owner" || a.role === "admin",
}));
vi.mock("@/lib/supabase/scoped", () => ({
  scopedClient: vi.fn(async (a: { tenantId: string }) => ({ from: (t: string) => h.fake.db.from(t).eq("tenant_id", a.tenantId) })),
}));
vi.mock("@/lib/inbox/crypto", () => ({ decryptToken: (t: string) => h.decrypt(t) }));
vi.mock("@/lib/logger", () => ({ createRequestLogger: () => h.log, logger: h.log }));

import { GET, POST, DELETE } from "./route";

const CHANNEL = { id: "ch1", tenant_id: "t1", provider: "whatsapp", access_token: "enc", meta: { waba_id: "777" } };
const ctx = (id = "ch1") => ({ params: Promise.resolve({ id }) });
const get = (id?: string) => GET({} as never, ctx(id));
const post = (body: unknown, id?: string) => POST({ json: async () => body } as never, ctx(id));
const del = (name: string, id?: string) => DELETE({ url: `http://x/api?name=${encodeURIComponent(name)}` } as never, ctx(id));

let fetchMock: ReturnType<typeof vi.fn>;
function meta(status: number, body: unknown) {
  fetchMock = vi.fn(async () => ({ ok: status < 300, status, text: async () => JSON.stringify(body) }));
  vi.stubGlobal("fetch", fetchMock);
}
const NEW = {
  name: "edgex_stage_check", language: "en", category: "UTILITY",
  bodyText: "Hi {{1}}, your application has an update. Reply to continue.", examples: { header: [], body: ["Ram"] },
};

beforeEach(() => {
  h.auth = { userId: "u1", tenantId: "t1", role: "admin" };
  h.decrypt = () => "PLAIN-TOKEN";
  h.fake = fakeSupabase({
    inbox_channels: [
      { ...CHANNEL, meta: { ...CHANNEL.meta } },
      { ...CHANNEL, id: "ch-other", tenant_id: "t2" },
      { ...CHANNEL, id: "ch-web", provider: "chatwoot" },
      { ...CHANNEL, id: "ch-nowaba", meta: {} },
    ],
  });
  meta(200, { data: [] });
});
afterEach(() => vi.unstubAllGlobals());

describe("access", () => {
  it("401 without a session", async () => {
    h.auth = null;
    expect((await get()).status).toBe(401);
  });

  it("admin only: 403 for a non-admin on GET, POST and DELETE, and Meta is never called", async () => {
    for (const role of ["counselor", "viewer"]) {
      h.auth = { userId: "u2", tenantId: "t1", role };
      expect((await get()).status).toBe(403);
      expect((await post(NEW)).status).toBe(403);
      expect((await del("edgex_stage_check")).status).toBe(403);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("404 for another tenant's channel", async () => {
    expect((await get("ch-other")).status).toBe(404);
  });

  it("422 NOT_WHATSAPP and 422 NO_WABA_ID", async () => {
    expect((await (await get("ch-web")).json()).error.code).toBe("NOT_WHATSAPP");
    const res = await get("ch-nowaba");
    expect(res.status).toBe(422);
    expect((await res.json()).error).toEqual({
      code: "NO_WABA_ID", message: "Add the WhatsApp Business Account ID in Settings → Communications to use templates.",
    });
  });

  it("500 TOKEN_UNAVAILABLE when the token can't be read (fails closed, Meta not called)", async () => {
    h.decrypt = () => {
      throw new Error("bad key");
    };
    const res = await get();
    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe("TOKEN_UNAVAILABLE");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("GET", () => {
  it("lists every status with the rejected reason and the body text", async () => {
    meta(200, {
      data: [
        { id: "1", name: "ok_one", language: "en", category: "UTILITY", status: "APPROVED", rejected_reason: "NONE", components: [{ type: "BODY", text: "Hello" }] },
        { id: "2", name: "bad_one", language: "en", category: "MARKETING", status: "REJECTED", rejected_reason: "INVALID_FORMAT", components: [{ type: "BODY", text: "Buy" }] },
        { id: "3", name: "wait_one", language: "en_US", category: "UTILITY", status: "PENDING", components: [] },
      ],
    });
    const { data } = await (await get()).json();
    expect(data.templates).toEqual([
      { id: "1", name: "ok_one", language: "en", category: "UTILITY", status: "APPROVED", rejectedReason: null, bodyText: "Hello" },
      { id: "2", name: "bad_one", language: "en", category: "MARKETING", status: "REJECTED", rejectedReason: "INVALID_FORMAT", bodyText: "Buy" },
      { id: "3", name: "wait_one", language: "en_US", category: "UTILITY", status: "PENDING", rejectedReason: null, bodyText: "" },
    ]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).not.toContain("status=APPROVED");
    expect(url).not.toContain("PLAIN-TOKEN");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer PLAIN-TOKEN");
  });

  it("502 with Meta's plain reason and no token in it", async () => {
    meta(400, { error: { code: 190, message: "Invalid OAuth access token PLAIN-TOKEN" } });
    const res = await get();
    expect(res.status).toBe(502);
    const text = JSON.stringify(await res.json());
    expect(text).toContain("access token is expired or invalid");
    expect(text).not.toContain("PLAIN-TOKEN");
  });
});

describe("POST", () => {
  it("Meta's rules are checked first: an invalid template → 422 TEMPLATE_INVALID and Meta is never called", async () => {
    for (const bad of [{ ...NEW, category: "AUTHENTICATION" }, { ...NEW, bodyText: "{{1}} hi" }, { ...NEW, examples: { header: [], body: [] } }, null]) {
      const res = await post(bad);
      expect(res.status).toBe(422);
      expect((await res.json()).error.code).toBe("TEMPLATE_INVALID");
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("200: sends the exact create payload to Graph and returns what Meta says (incl. a changed category)", async () => {
    meta(200, { id: "tpl-9", status: "PENDING", category: "MARKETING" });
    const res = await post(NEW);
    expect(res.status).toBe(200);
    expect((await res.json()).data).toEqual({ id: "tpl-9", status: "PENDING", category: "MARKETING" });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/777\/message_templates$/);
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body as string)).toEqual({
      name: "edgex_stage_check", language: "en", category: "UTILITY",
      components: [{ type: "BODY", text: "Hi {{1}}, your application has an update. Reply to continue.", example: { body_text: [["Ram"]] } }],
    });
  });

  it("502 on a Meta failure, no token in it", async () => {
    meta(400, { error: { code: 100, message: "Name already used, token PLAIN-TOKEN" } });
    const res = await post(NEW);
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).not.toContain("PLAIN-TOKEN");
  });
});

describe("DELETE", () => {
  it("deletes by name, encoded in the URL", async () => {
    meta(200, { success: true });
    const res = await del("edgex_stage_check");
    expect(res.status).toBe(200);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toMatch(/\/777\/message_templates\?name=edgex_stage_check$/);
    expect(init.method).toBe("DELETE");
  });

  it("a name that isn't a template name (e.g. trying to add query params) → 422, Meta not called", async () => {
    const res = await del("x&hsm_id=1");
    expect(res.status).toBe(422);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("502 on a Meta failure, no token in it", async () => {
    meta(400, { error: { code: 100, message: "Unknown template PLAIN-TOKEN" } });
    const res: Row = await del("edgex_stage_check");
    expect(res.status).toBe(502);
    expect(JSON.stringify(await res.json())).not.toContain("PLAIN-TOKEN");
  });
});
