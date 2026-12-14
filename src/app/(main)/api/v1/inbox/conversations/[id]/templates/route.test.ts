import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { AuthContext } from "@/lib/api/auth";
import { fakeSupabase } from "@/test/fake-supabase";

// EDGEX-272: the approved WhatsApp templates a chat can send.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

const { authMock, scopeMock } = vi.hoisted(() => ({ authMock: vi.fn(), scopeMock: vi.fn() }));
let fake: ReturnType<typeof fakeSupabase>;

vi.mock("@/lib/api/auth", () => ({ authenticateRequest: () => authMock() }));
vi.mock("@/lib/inbox/scope", () => ({ canAccessConversationLead: () => scopeMock() }));
vi.mock("@/lib/inbox/crypto", () => ({ decryptToken: (t: string) => `plain:${t}` }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}), createServiceClient: async () => fake.db }));

import { GET } from "./route";

const AUTH = { userId: "u1", tenantId: "t1", role: "admin", permissions: {} } as unknown as AuthContext;
const get = (id = "conv-1") => GET({} as never, { params: Promise.resolve({ id }) });
const graph = (status: number, body: unknown) => vi.fn(async () => ({ ok: status < 400, status, text: async () => JSON.stringify(body) }));

const TEMPLATES = [
  { name: "hello_world", language: "en_US", category: "UTILITY", components: [{ type: "BODY", text: "Welcome!" }] },
  { name: "promo", language: "en", components: [{ type: "HEADER", format: "IMAGE" }, { type: "BODY", text: "x" }] },
];

function seed(over: { provider?: string; meta?: Row } = {}) {
  fake = fakeSupabase({
    conversations: [
      { id: "conv-1", tenant_id: "t1", lead_id: null, channel_id: "ch1", provider: over.provider ?? "whatsapp", assignee_type: "unassigned", assigned_to_user_id: null },
      { id: "conv-x", tenant_id: "t2", lead_id: null, channel_id: "chx", provider: "whatsapp" },
    ],
    inbox_channels: [{ id: "ch1", tenant_id: "t1", provider: "whatsapp", access_token: "enc", meta: over.meta ?? { waba_id: "waba1" } }],
  });
}

beforeEach(() => {
  authMock.mockReset().mockResolvedValue(AUTH);
  scopeMock.mockReset().mockResolvedValue(true);
  seed();
  vi.stubGlobal("fetch", graph(200, { data: TEMPLATES }));
});
afterEach(() => vi.unstubAllGlobals());

describe("GET /conversations/[id]/templates", () => {
  it("401 without a session", async () => {
    authMock.mockResolvedValue(null);
    expect((await get()).status).toBe(401);
  });

  it("404 for another tenant's chat", async () => {
    expect((await get("conv-x")).status).toBe(404);
  });

  it("403 when the person's scope can't see the chat's lead", async () => {
    scopeMock.mockResolvedValue(false);
    expect((await get()).status).toBe(403);
  });

  it("422 NOT_WHATSAPP on another channel", async () => {
    seed({ provider: "chatwoot" });
    const res = await get();
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe("NOT_WHATSAPP");
  });

  it("422 NO_WABA_ID with the plain fix when the channel has no WABA id", async () => {
    seed({ meta: {} });
    const res = await get();
    expect(res.status).toBe(422);
    expect((await res.json()).error).toEqual({
      code: "NO_WABA_ID",
      message: "Add the WhatsApp Business Account ID in Settings → Communications to use templates.",
    });
  });

  it("200 with the supported list and how many can't be sent yet", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    const { data } = await res.json();
    expect(data.unsupportedCount).toBe(1);
    expect(data.templates.map((t: Row) => t.name)).toEqual(["hello_world"]);
    const [url, init] = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/waba1/message_templates");
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer plain:enc");
  });

  it("502 with the plain reason when Meta fails, and no token in it", async () => {
    vi.stubGlobal("fetch", graph(401, { error: { code: 190, message: "Error validating access token plain:enc" } }));
    const res = await get();
    expect(res.status).toBe(502);
    const json = await res.json();
    expect(json.error.message).toBe("The WhatsApp connection's access token is expired or invalid. Ask an admin to reconnect it in Settings.");
    expect(JSON.stringify(json)).not.toContain("plain:enc");
  });
});
