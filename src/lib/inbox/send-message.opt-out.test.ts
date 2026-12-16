// EDGEX-274: sendMessage() is the ONE place STOP is enforced. Mocked DB.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";

const { createServiceClient, adapterSend } = vi.hoisted(() => ({ createServiceClient: vi.fn(), adapterSend: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient }));
vi.mock("./crypto", () => ({ decryptToken: (t: string) => t }));
vi.mock("./adapters", () => ({
  getAdapter: () => ({ capabilities: { requiresTemplateOutsideWindow: true, sessionWindowHours: 24 }, sendMessage: adapterSend }),
}));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { sendMessage, type SendMessageInput } from "./send-message";

const PHONE = "9779800000001";
const now = () => new Date().toISOString();
const ai = { type: "ai_agent", aiMetadata: {} } as const;
const human = { type: "human_agent", userId: "u1" } as const;

function setup(o: { automated?: boolean; marketing?: boolean; provider?: string; lastInbound?: string; failed?: Record<string, unknown>; tenant?: string; fail?: (c: FakeCall) => string | null } = {}) {
  const f = fakeSupabase({
    conversations: [{ id: "c1", tenant_id: "t1", channel_id: "ch1", provider: o.provider ?? "whatsapp", external_contact_id: PHONE, contact_phone: `+${PHONE}`, meta: {} }],
    inbox_channels: [{ id: "ch1", tenant_id: "t1", provider: o.provider ?? "whatsapp", access_token: "tok", status: "active", meta: {} }],
    messages: [
      { id: "in1", tenant_id: "t1", conversation_id: "c1", direction: "inbound", provider_timestamp: o.lastInbound ?? now(), created_at: now() },
      ...(o.failed ? [{ id: "f1", tenant_id: "t1", conversation_id: "c1", direction: "outbound", status: "failed", content_text: "x", attachments: [], error: "[130429] try later", ...o.failed }] : []),
    ],
    inbox_opt_outs: [{ id: "o1", tenant_id: o.tenant ?? "t1", provider: "whatsapp", contact_key: PHONE, automated_stopped_at: o.automated ? now() : null, marketing_stopped_at: o.marketing ? now() : null }],
  }, { fail: o.fail });
  createServiceClient.mockResolvedValue(f.db);
  return f;
}
const send = (over: Partial<SendMessageInput>) => sendMessage({ tenantId: "t1", conversationId: "c1", content: "hi", author: ai, ...over } as SendMessageInput);
const template = (category?: string) => ({ name: "offer", languageCode: "en", category });

beforeEach(() => {
  vi.clearAllMocks();
  adapterSend.mockResolvedValue({ providerMessageId: "wamid.out", sentAt: now() });
});

const refused = async (p: ReturnType<typeof send>, f: ReturnType<typeof setup>, error = "CONTACT_OPTED_OUT") => {
  expect(await p).toMatchObject({ status: "failed", error, retryable: false });
  expect(adapterSend).not.toHaveBeenCalled();
  expect(f.calls.filter((c) => c.table === "messages" && c.op === "insert")).toHaveLength(0);
};

describe("after STOP", () => {
  it("the AI and automatic system messages are held back: nothing saved, nothing sent", async () => {
    const f = setup({ automated: true, marketing: true });
    await refused(send({}), f);
    await refused(send({ author: { type: "system" } }), f);
  });
  it("an AI message can't slip through as a template either", async () => {
    const f = setup({ automated: true });
    await refused(send({ template: template("UTILITY") }), f);
  });
  it("a counselor can still write, and send a service template", async () => {
    setup({ automated: true, marketing: true });
    expect((await send({ author: human })).status).toBe("sent");
    expect((await send({ author: human, template: template("UTILITY") })).status).toBe("sent");
  });
  it("a counselor can't send marketing; an unknown category counts as marketing", async () => {
    const f = setup({ marketing: true });
    await refused(send({ author: human, template: template("MARKETING") }), f);
    await refused(send({ author: human, template: template(undefined) }), f);
  });
  it("only the confirmation of the STOP itself goes out", async () => {
    setup({ automated: true, marketing: true });
    expect((await send({ optOutConfirmation: true })).status).toBe("sent");
  });
  it("retrying an AI message by hand is still an automatic message", async () => {
    const f = setup({ automated: true, failed: { author_type: "ai_agent" } });
    await refused(send({ author: human, retryMessageId: "f1" }), f);
    expect(f.tables.messages.find((m) => m.id === "f1")).toMatchObject({ status: "failed" });
  });
});

describe("retrying a failed template after STOP (it would go out as plain text)", () => {
  const retry = () => send({ author: human, retryMessageId: "f1" });
  it.each(["MARKETING", "UNKNOWN"])("a counselor's failed %s template is held back", async (template_category) => {
    const f = setup({ automated: true, marketing: true, failed: { author_type: "human_agent", template_category } });
    await refused(retry(), f);
    expect(f.tables.messages.find((m) => m.id === "f1")).toMatchObject({ status: "failed" });
  });
  it("a failed service template, or the counselor's own failed words, can be retried", async () => {
    setup({ automated: true, marketing: true, failed: { author_type: "human_agent", template_category: "UTILITY" } });
    expect((await retry()).status).toBe("sent");
    setup({ automated: true, marketing: true, failed: { author_type: "human_agent" } });
    expect((await retry()).status).toBe("sent");
  });
  it("a template's category is saved with the message; plain text has none", async () => {
    const f = setup();
    await send({ author: human, template: template("marketing") });
    await send({ author: human, template: template(undefined) });
    await send({ author: human });
    expect(f.tables.messages.slice(1).map((m) => m.template_category)).toEqual(["MARKETING", "UNKNOWN", undefined]);
  });
});

describe("after START", () => {
  it("automatic messages go out again, marketing does not", async () => {
    const f = setup({ marketing: true });
    expect((await send({})).status).toBe("sent");
    adapterSend.mockClear();
    f.calls.length = 0;
    await refused(send({ author: human, template: template("MARKETING") }), f);
  });
});

describe("the check itself", () => {
  it("can't be read → a restricted message is NOT sent, a counselor's is", async () => {
    const f = setup({ fail: (c) => (c.table === "inbox_opt_outs" ? "db down" : null) });
    await refused(send({}), f, "OPT_OUT_CHECK_FAILED");
    expect((await send({ author: human })).status).toBe("sent");
  });
  it("another company's STOP has no effect here", async () => {
    setup({ automated: true, tenant: "t2" });
    expect((await send({})).status).toBe("sent");
  });
  it("the website chat is not checked at all", async () => {
    const f = setup({ automated: true, provider: "chatwoot" });
    expect((await send({})).status).toBe("sent");
    expect(f.calls.some((c) => c.table === "inbox_opt_outs")).toBe(false);
  });
  it("the 24-hour rule still comes first", async () => {
    setup({ lastInbound: "2026-01-01T00:00:00.000Z" });
    expect(await send({ optOutConfirmation: true })).toMatchObject({ error: "OUTSIDE_SESSION_WINDOW" });
    expect(adapterSend).not.toHaveBeenCalled();
  });
});
