import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { AuthContext } from "@/lib/api/auth";
import { fakeSupabase } from "@/test/fake-supabase";

// EDGEX-264: a send that didn't happen is never a 200 (422 window closed, 502 failed, 409 retry refused),
// and opening a WhatsApp chat marks the student's latest message read, after the response.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

const { authMock, sendMessageMock, afterMock, markReadMock } = vi.hoisted(() => ({
  authMock: vi.fn(),
  sendMessageMock: vi.fn(),
  afterMock: vi.fn(),
  markReadMock: vi.fn(),
}));
let fake: ReturnType<typeof fakeSupabase>;

vi.mock("@/lib/api/auth", () => ({ authenticateRequest: () => authMock() }));
vi.mock("@/lib/inbox/send-message", () => {
  class RetryNotAllowedError extends Error {}
  return { sendMessage: (i: Row) => sendMessageMock(i), RetryNotAllowedError };
});
vi.mock("@/lib/inbox/scope", () => ({ canAccessConversationLead: async () => true }));
vi.mock("@/lib/inbox/claim", () => ({ replyLock: async () => null }));
vi.mock("@/lib/inbox/adapters", () => ({ getAdapter: () => ({ markRead: markReadMock }) }));
vi.mock("@/lib/inbox/crypto", () => ({ decryptToken: (t: string) => `plain:${t}` }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({}), createServiceClient: async () => fake.db }));
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return { ...actual, after: afterMock };
});

import { GET, POST } from "./route";
import { RetryNotAllowedError } from "@/lib/inbox/send-message";

const AUTH = { userId: "u1", tenantId: "t1", role: "admin", permissions: {} } as unknown as AuthContext;
const params = { params: Promise.resolve({ id: "conv-1" }) };
const postJson = (body: Row) => POST({ headers: { get: () => "application/json" }, json: async () => body } as never, params);
const get = () => GET({ url: "http://x/api/v1/inbox/conversations/conv-1/messages" } as never, params);

function seed(provider: string) {
  fake = fakeSupabase({
    conversations: [{ id: "conv-1", tenant_id: "t1", lead_id: null, channel_id: "ch1", provider, assignee_type: "unassigned", assigned_to_user_id: null, unread_count: 2 }],
    tenants: [{ id: "t1", timezone: "Asia/Kathmandu" }],
    inbox_channels: [{ id: "ch1", tenant_id: "t1", provider, external_account_id: "pn", display_name: "WA", status: "active", access_token: "enc", webhook_verify_token_hash: null, meta: { waba_id: "waba1" } }],
    messages: [
      { id: "in-old", tenant_id: "t1", conversation_id: "conv-1", channel_id: "ch1", direction: "inbound", provider_message_id: "wamid.old", created_at: "2026-12-12T08:00:00.000Z" },
      { id: "in-new", tenant_id: "t1", conversation_id: "conv-1", channel_id: "ch1", direction: "inbound", provider_message_id: "wamid.new", created_at: new Date(Date.now() - 60_000).toISOString() },
    ],
  });
}

beforeEach(() => {
  authMock.mockReset().mockResolvedValue(AUTH);
  sendMessageMock.mockReset();
  afterMock.mockReset();
  markReadMock.mockReset().mockResolvedValue(undefined);
  seed("whatsapp");
});

describe("POST /messages — a person who typed STOP (EDGEX-274)", () => {
  it("a held-back marketing template → 422 in plain words", async () => {
    sendMessageMock.mockResolvedValue({ messageId: "", providerMessageId: null, status: "failed", error: "CONTACT_OPTED_OUT", retryable: false });
    const res = await postJson({ content: "x" });
    expect(res.status).toBe(422);
    expect((await res.json()).error).toMatchObject({ code: "CONTACT_OPTED_OUT", message: expect.stringContaining("typed STOP") });
  });
  it("the STOP list can't be read → 503, try again", async () => {
    sendMessageMock.mockResolvedValue({ messageId: "", providerMessageId: null, status: "failed", error: "OPT_OUT_CHECK_FAILED", retryable: false });
    expect((await postJson({ content: "x" })).status).toBe(503);
  });
});

describe("POST /messages — failures are never a silent 200", () => {
  afterEach(() => vi.useRealTimers());

  it("outside the 24h window → 422 OUTSIDE_SESSION_WINDOW with the close time in the team's time zone", async () => {
    // The message shows the year only when it is not the current one, so the clock is fixed.
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-13T09:00:00.000Z") });
    sendMessageMock.mockResolvedValue({ messageId: "", providerMessageId: null, status: "failed", error: "OUTSIDE_SESSION_WINDOW", windowClosedAt: "2026-12-12T09:00:00.000Z" });
    const res = await postJson({ content: "late reply" });
    expect(res.status).toBe(422);
    const json = await res.json();
    expect(json.error.code).toBe("OUTSIDE_SESSION_WINDOW");
    // 09:00 UTC = 2:45 PM in Kathmandu
    expect(json.error.message).toBe("The 24-hour reply window closed on Dec 12, 2:45 PM. WhatsApp only allows an approved template now.");
  });

  it("outside the window with no inbound ever → 422 without a date", async () => {
    sendMessageMock.mockResolvedValue({ messageId: "", providerMessageId: null, status: "failed", error: "OUTSIDE_SESSION_WINDOW", windowClosedAt: null });
    const json = await (await postJson({ content: "hi" })).json();
    expect(json.error.message).toBe("The 24-hour reply window closed. WhatsApp only allows an approved template now.");
  });

  it("a provider failure → 502 SEND_FAILED with the plain reason, messageId and retryable", async () => {
    sendMessageMock.mockResolvedValue({ messageId: "m9", providerMessageId: null, status: "failed", error: "Sending too fast. Wait a moment and retry.", retryable: true });
    const res = await postJson({ content: "hi" });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({
      error: { code: "SEND_FAILED", message: "Sending too fast. Wait a moment and retry.", details: { messageId: "m9", retryable: true } },
    });
  });

  it("retry_message_id alone is accepted and passed through → 200 on success", async () => {
    sendMessageMock.mockResolvedValue({ messageId: "failed-1", providerMessageId: "wamid.r", status: "sent" });
    const res = await postJson({ retry_message_id: "failed-1" });
    expect(res.status).toBe(200);
    expect(sendMessageMock.mock.calls[0][0]).toMatchObject({ retryMessageId: "failed-1", tenantId: "t1", conversationId: "conv-1" });
  });

  it("a refused retry (another tenant's or chat's id, a second click) → 409 and nothing about the row leaks", async () => {
    sendMessageMock.mockRejectedValue(new RetryNotAllowedError("This message can't be retried."));
    const res = await postJson({ retry_message_id: "someone-elses" });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: { code: "RETRY_NOT_ALLOWED", message: "This message can't be retried." } });
  });

  it("a normal send is unchanged (200 with the result)", async () => {
    sendMessageMock.mockResolvedValue({ messageId: "m1", providerMessageId: "wamid.1", status: "sent" });
    const res = await postJson({ content: "hello" });
    expect(res.status).toBe(200);
    expect((await res.json()).data).toMatchObject({ messageId: "m1", status: "sent" });
  });
});

describe("GET /messages — WhatsApp mark-read", () => {
  it("WhatsApp: schedules after() that marks the latest inbound (with a wamid) read on its channel", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(afterMock).toHaveBeenCalledTimes(1);
    expect(markReadMock).not.toHaveBeenCalled(); // only after the response
    await afterMock.mock.calls[0][0]();
    expect(markReadMock).toHaveBeenCalledWith(expect.objectContaining({ id: "ch1", access_token: "plain:enc" }), "wamid.new");
  });

  it("not WhatsApp: no mark-read is scheduled", async () => {
    seed("chatwoot");
    await get();
    expect(afterMock).not.toHaveBeenCalled();
  });

  it("a mark-read failure never affects GET (200) and is swallowed", async () => {
    markReadMock.mockRejectedValue(new Error("meta down"));
    const res = await get();
    expect(res.status).toBe(200);
    await expect(afterMock.mock.calls[0][0]()).resolves.toBeUndefined();
  });

  it("two GETs in a row (open, then a 12 s refresh) → markRead exactly once", async () => {
    await get();
    await get();
    expect(afterMock).toHaveBeenCalledTimes(1);
    await afterMock.mock.calls[0][0]();
    expect(markReadMock).toHaveBeenCalledTimes(1);
    expect(fake.tables.conversations[0].unread_count).toBe(0);
  });

  it("a chat with nothing unread → no mark-read, and the GET response is the same", async () => {
    fake.tables.conversations[0].unread_count = 0;
    const res = await get();
    expect(res.status).toBe(200);
    expect((await res.json()).data.map((m: Row) => m.id)).toEqual(["in-old", "in-new"]);
    expect(afterMock).not.toHaveBeenCalled();
    expect(markReadMock).not.toHaveBeenCalled();
  });

  it("nothing to mark when the latest inbound is older than 30 days", async () => {
    fake.tables.messages.forEach((m) => (m.created_at = "2025-01-01T00:00:00.000Z"));
    await get();
    await afterMock.mock.calls[0][0]();
    expect(markReadMock).not.toHaveBeenCalled();
  });
});

describe("POST /messages — EDGEX-272 send an approved template", () => {
  const INTAKE = {
    name: "intake", language: "en", category: "UTILITY",
    components: [{ type: "HEADER", format: "TEXT", text: "Hi {{1}}" }, { type: "BODY", text: "Your {{1}} visit is on {{2}}." }],
  };
  const PROMO = { name: "promo", language: "en", components: [{ type: "HEADER", format: "IMAGE" }, { type: "BODY", text: "x" }] };
  const pick = (over: Row = {}) => ({ template: { name: "intake", language: "en", header: ["Ram"], body: ["UK", "Monday"], ...over } });

  beforeEach(() => {
    // The student's last message is two days old: the 24 h window is closed.
    fake.tables.messages.forEach((m) => (m.created_at = new Date(Date.now() - 48 * 3600 * 1000).toISOString()));
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ data: [INTAKE, PROMO] }) })));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("a template together with text (or a retry) → 422, nothing sent", async () => {
    expect((await postJson({ ...pick(), content: "hi" })).status).toBe(422);
    expect((await postJson({ ...pick(), retry_message_id: "f1" })).status).toBe(422);
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it("server re-validates: an unknown or unsupported template → 422 TEMPLATE_INVALID, nothing sent", async () => {
    for (const over of [{ name: "not_approved" }, { name: "intake", language: "es" }, { name: "promo", header: [], body: [] }]) {
      const res = await postJson(pick(over));
      expect(res.status).toBe(422);
      expect((await res.json()).error.code).toBe("TEMPLATE_INVALID");
    }
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it("server re-validates: wrong blank count or a newline in a blank → 422 with the reason", async () => {
    const few = await postJson(pick({ body: ["UK"] }));
    expect(few.status).toBe(422);
    expect((await few.json()).error).toEqual({ code: "TEMPLATE_INVALID", message: "Fill in every blank of this template." });
    const nl = await postJson(pick({ body: ["U\nK", "Monday"] }));
    expect((await nl.json()).error.message).toBe("A blank can't contain a new line.");
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it("a valid template outside the 24 h window → 200, sendMessage gets the template + the rendered text", async () => {
    sendMessageMock.mockResolvedValue({ messageId: "m1", providerMessageId: "wamid.t", status: "sent" });
    const res = await postJson(pick());
    expect(res.status).toBe(200);
    expect((await res.json()).error).toBeUndefined();
    expect(sendMessageMock.mock.calls[0][0]).toMatchObject({
      tenantId: "t1",
      conversationId: "conv-1",
      content: "Hi Ram\nYour UK visit is on Monday.",
      template: {
        name: "intake", languageCode: "en",
        components: [
          { type: "header", parameters: [{ type: "text", text: "Ram" }] },
          { type: "body", parameters: [{ type: "text", text: "UK" }, { type: "text", text: "Monday" }] },
        ],
      },
    });
  });

  it("a provider failure → 502 with the plain reason", async () => {
    sendMessageMock.mockResolvedValue({ messageId: "m9", providerMessageId: null, status: "failed", error: "Template problem: paused.", retryable: false });
    const res = await postJson(pick());
    expect(res.status).toBe(502);
    expect((await res.json()).error.message).toBe("Template problem: paused.");
  });

  it("not a WhatsApp chat → 422 NOT_WHATSAPP", async () => {
    seed("chatwoot");
    const res = await postJson(pick());
    expect((await res.json()).error.code).toBe("NOT_WHATSAPP");
    expect(sendMessageMock).not.toHaveBeenCalled();
  });
});

describe("GET /messages — EDGEX-266 newest page first", () => {
  const getUrl = (qs: string) => GET({ url: `http://x/api/v1/inbox/conversations/conv-1/messages${qs}` } as never, params);
  const msg = (id: string, created_at: string) => ({ id, tenant_id: "t1", conversation_id: "conv-1", channel_id: "ch1", direction: "outbound", provider_message_id: null, created_at });

  beforeEach(() => {
    fake.tables.messages = [
      msg("a", "2026-12-01T00:00:00.000Z"),
      msg("b", "2026-12-02T00:00:00.000Z"),
      msg("c2", "2026-12-03T00:00:00.000Z"), // c1 + c2 share one created_at (one transaction)
      msg("c1", "2026-12-03T00:00:00.000Z"),
      msg("d", "2026-12-04T00:00:00.000Z"),
    ];
  });

  it("orders created_at desc then id desc, takes the newest `limit`, returns them oldest→newest", async () => {
    const res = await getUrl("?limit=3");
    expect((await res.json()).data.map((m: Row) => m.id)).toEqual(["c1", "c2", "d"]);
  });

  it("id breaks a created_at tie: with limit 2 the page edge keeps c2 (higher id) and drops c1", async () => {
    const res = await getUrl("?limit=2");
    expect((await res.json()).data.map((m: Row) => m.id)).toEqual(["c2", "d"]);
  });

  it("`before` is inclusive (lte), so rows sharing the edge created_at are not skipped", async () => {
    const res = await getUrl("?before=2026-12-03T00:00:00.000Z&limit=50");
    expect((await res.json()).data.map((m: Row) => m.id)).toEqual(["a", "b", "c1", "c2"]);
    const sel = fake.calls.find((c) => c.table === "messages" && c.op === "select")!;
    expect(sel.filters).toContainEqual(["lte", "created_at", "2026-12-03T00:00:00.000Z"]);
    expect(sel.filters.some(([k]) => k === "lt")).toBe(false);
  });
});

describe("what the browser receives (EDGEX-307)", () => {
  const PHONE = "9779841234567";
  const WAMID = `wamid.${Buffer.from(PHONE).toString("base64")}`;

  it("GET sends only the named fields", async () => {
    fake.tables.messages = [{
      id: "m1", tenant_id: "t1", conversation_id: "conv-1", channel_id: "ch1", direction: "outbound", author_type: "system",
      content_text: "Hello", status: "sent", error: null, provider_timestamp: null, created_at: "2026-12-12T08:00:00.000Z",
      provider_message_id: WAMID, ai_metadata: { phone: PHONE }, interactive_reply: { id: PHONE }, some_new_column: PHONE,
      attachments: [{ type: "image", path: "p/1", filename: "a.jpg", size: 3, error: `bad ${PHONE}`, provider_media_id: PHONE, bucket: "b" }],
    }];
    const { data } = await (await get()).json();
    expect(data).toEqual([{
      id: "m1", direction: "outbound", author_type: "system", content_text: "Hello", status: "sent", error: null,
      provider_timestamp: null, created_at: "2026-12-12T08:00:00.000Z", is_automatic: true,
      attachments: [{ type: "image", path: "p/1", filename: "a.jpg", size: 3, error: "failed" }],
    }]);
  });

  it("POST drops the provider's message id", async () => {
    sendMessageMock.mockResolvedValue({ messageId: "m9", providerMessageId: WAMID, status: "sent" });
    const { data } = await (await postJson({ content: "hi" })).json();
    expect(data).toEqual({ messageId: "m9", status: "sent" });
  });
});

describe("POST /messages — a draft from another chat (EDGEX-307)", () => {
  it.each([{ approve_draft_id: "other-draft" }, { approve_draft_id: "other-draft", content: "my own text" }])("is not found and nothing is sent: %o", async (body) => {
    fake = fakeSupabase({
      conversations: [{ id: "conv-1", tenant_id: "t1", lead_id: null, channel_id: "ch1", provider: "whatsapp" }],
      messages: [{ id: "other-draft", tenant_id: "t1", conversation_id: "conv-2", status: "draft", content_text: "their number" }],
    });
    expect((await postJson(body)).status).toBe(404);
    expect(sendMessageMock).not.toHaveBeenCalled();
  });
});

// EDGEX-308: while every Inbox user may read these chats, only the person handling one clears it and sends blue ticks.
describe("GET /messages — reading is not answering (every-WhatsApp-chat setting)", () => {
  const RAM = "u-ram";
  function setup(chat: Row, tenant: Row = { inbox_mask_contacts: true, inbox_all_whatsapp: true }, fail?: Parameters<typeof fakeSupabase>[1]) {
    seed((chat.provider as string) ?? "whatsapp");
    const tables = fake.tables;
    Object.assign(tables.conversations[0], { inbox_channels: { accept_required: true } }, chat);
    tables.tenants = [{ id: "t1", ...tenant }];
    fake = fakeSupabase(tables, fail);
  }
  const held = (by: string) => ({ assignee_type: "human", assigned_to_user_id: by });
  const unread = () => fake.tables.conversations[0].unread_count;
  async function expectCleared(cleared: boolean) {
    expect((await get()).status).toBe(200);
    expect(unread()).toBe(cleared ? 0 : 2);
    expect(afterMock).toHaveBeenCalledTimes(cleared ? 1 : 0);
  }

  it("the handler opens it: cleared, ticks sent", async () => {
    setup(held("u1"));
    await expectCleared(true);
  });
  it.each(["staff", "admin", "owner"])("someone else's chat, opened by %s: left unread, no ticks", async (role) => {
    authMock.mockResolvedValue({ ...AUTH, role });
    setup(held(RAM));
    await expectCleared(false);
  });
  it.each([
    ["nobody is handling it", { assignee_type: "unassigned" }],
    ["the AI is handling it", { assignee_type: "ai" }],
    ["its handler was deleted", { assignee_type: "human", assigned_to_user_id: null }],
  ])("%s: left unread, no ticks", async (_name, chat) => {
    setup(chat);
    await expectCleared(false);
  });
  it("handed over between the read and the update: the new handler's count stays", async () => {
    setup(held("u1"), undefined, {
      fail: (c) => {
        if (c.table === "conversations" && c.op === "update") fake.tables.conversations[0].assigned_to_user_id = RAM;
        return null;
      },
    });
    await expectCleared(false);
  });
  it("a website chat: as before", async () => {
    setup({ provider: "chatwoot", ...held(RAM) });
    expect((await get()).status).toBe(200);
    expect(unread()).toBe(0);
  });
  it("a channel without must-accept: as before", async () => {
    setup({ inbox_channels: {}, ...held(RAM) });
    await expectCleared(true);
  });
  it.each([
    ["setting off", { inbox_mask_contacts: true, inbox_all_whatsapp: false }],
    ["masking off", { inbox_mask_contacts: false, inbox_all_whatsapp: true }],
  ])("%s: as before", async (_name, tenant) => {
    setup(held(RAM), tenant);
    await expectCleared(true);
  });
});
