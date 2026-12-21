// @vitest-environment node
//
// EDGEX-292 G1: an emergency stop must not leave WhatsApp chats at "AI replying". In-memory database; nothing is ever sent.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";

const { sendMessage, notify, audit } = vi.hoisted(() => ({ sendMessage: vi.fn(), notify: vi.fn(), audit: vi.fn() }));
vi.mock("./send-message", () => ({ sendMessage }));
vi.mock("@/lib/notifications", () => ({ NotificationTypes: {}, upsertThreadNotification: notify, createNotification: vi.fn(), createNotificationsExcept: vi.fn(), getTenantAdminRecipients: async () => ["admin-1"] }));
vi.mock("@/lib/api/audit", () => ({ createAuditLog: audit, emitEvent: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: async () => { throw new Error("no real database in this test"); } }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { stopWhatsappAiWhereNotCovered } from "./whatsapp-ai";
import { sweepPersonRequests } from "./whatsapp-person-request";

const T = "t1";
const PHONE = "9779800000001";
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
type Row = Record<string, unknown>;
const on = () => ({ accept_required: true, whatsapp_ai: { mode: "test", siteId: "admizz-test", siteHost: "admizzeducation.com", testNumbers: [PHONE] } });
const chat = (id: string, over: Row = {}): Row => ({ id, tenant_id: T, channel_id: "ch1", provider: "whatsapp", external_contact_id: PHONE, contact_phone: `+${PHONE}`, contact_display_name: "Sita", status: "open", assignee_type: "unassigned", assigned_to_user_id: null, ai_autonomy: "autonomous", meta: {}, ...over });
const student = (conversation: string, msAgo: number, text = "What is the UK visa fee?"): Row => ({ id: `m-${conversation}-${msAgo}`, tenant_id: T, conversation_id: conversation, channel_id: "ch1", direction: "inbound", author_type: "customer", content_text: text, attachments: [], status: "received", created_at: ago(msAgo), provider_timestamp: ago(msAgo) });

function seed(o: { chats?: Row[]; messages?: Row[]; channel?: Row; tenant?: Row; extra?: Record<string, Row[]> } = {}) {
  return fakeSupabase({
    conversations: o.chats ?? [chat("c1")],
    inbox_channels: [{ id: "ch1", tenant_id: T, provider: "whatsapp", status: "active", meta: on(), ...o.channel }, ...(o.extra?.inbox_channels ?? [])],
    tenants: [{ id: T, ai_enabled: true, industry_id: "education_consultancy", ...o.tenant }, ...(o.extra?.tenants ?? [])],
    messages: o.messages ?? [student("c1", 5 * 60_000)],
    tenant_users: [{ tenant_id: T, user_id: "u1", role: "staff", suspended_at: null, positions: null }],
  }, { stamp: true });
}
const stop = (f: ReturnType<typeof seed>) => stopWhatsappAiWhereNotCovered(f.db as never);

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("INBOX_WHATSAPP_AI_ENABLED", "true");
  vi.stubEnv("ZUNKIREE_SEARCH_URL", "https://search.test");
  vi.stubEnv("ZUNKIREE_SEARCH_KEY", "k");
});
afterEach(() => vi.unstubAllEnvs());

const state = (f: ReturnType<typeof seed>, id = "c1") => f.tables.conversations.find((c) => c.id === id) as Row & { meta: Row };
const nothingSent = () => { expect(sendMessage).not.toHaveBeenCalled(); };

describe("G1: a switch goes off, the chat leaves AI replying", () => {
  it.each([
    ["the server switch", () => vi.stubEnv("INBOX_WHATSAPP_AI_ENABLED", ""), {}],
    ["the search address", () => vi.stubEnv("ZUNKIREE_SEARCH_URL", ""), {}],
    ["the company's AI", () => {}, { tenant: { ai_enabled: false } }],
    ["a company that is not education", () => {}, { tenant: { industry_id: "it_agency" } }],
    ["a disconnected channel", () => {}, { channel: { status: "disconnected" } }],
    ["a channel in error", () => {}, { channel: { status: "error" } }],
    ["the channel's own Off", () => {}, { channel: { meta: { accept_required: true, whatsapp_ai: { mode: "off", siteId: "", siteHost: "", testNumbers: [] } } } }],
    ["a number taken off the list", () => {}, { channel: { meta: { accept_required: true, whatsapp_ai: { mode: "test", siteId: "admizz-test", siteHost: "admizzeducation.com", testNumbers: ["9779800000002"] } } } }],
    ["must-accept turned off", () => {}, { channel: { meta: { whatsapp_ai: { mode: "test", siteId: "admizz-test", siteHost: "admizzeducation.com", testNumbers: [PHONE] } } } }],
  ])("%s", async (_name, change, o) => {
    change();
    const f = seed({ ...(o as object), chats: [chat("c1"), chat("c2")], messages: [student("c1", 5 * 60_000), student("c2", 5 * 60_000)] });
    expect(await stop(f)).toEqual({ stopped: 2, flagged: 2 });
    for (const id of ["c1", "c2"]) {
      expect(state(f, id).ai_autonomy).toBe("off");
      expect(state(f, id).meta.needs_human).toMatchObject({ reason: "ai_stopped" });
    }
    nothingSent();
  });

  it("a deleted channel", async () => {
    const f = seed();
    f.tables.inbox_channels.length = 0;
    expect(await stop(f)).toMatchObject({ stopped: 1 });
    expect(state(f).ai_autonomy).toBe("off");
  });

  it("with the server switch off it still works, and tells the team before anyone else", async () => {
    vi.stubEnv("INBOX_WHATSAPP_AI_ENABLED", "");
    const f = seed();
    expect(await stop(f)).toEqual({ stopped: 1, flagged: 1 });
    expect(notify).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(notify.mock.calls)).toContain("AI replies were switched off");
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "inbox.whatsapp_ai_stopped" }));
    nothingSent();
  });

  it("a chat with nobody waiting just goes to AI off: no flag, no alert", async () => {
    const f = seed({ tenant: { ai_enabled: false }, messages: [student("c1", 5 * 60_000), { ...student("c1", 60_000), id: "a", direction: "outbound", author_type: "ai_agent", status: "sent", ai_metadata: { source: "whatsapp_ai", reply_to: "x" } }] });
    expect(await stop(f)).toEqual({ stopped: 1, flagged: 0 });
    expect(state(f).ai_autonomy).toBe("off");
    expect(state(f).meta.needs_human).toBeUndefined();
    expect(notify).not.toHaveBeenCalled();
  });

  it("the waiting student is not told anything, now or five minutes later", async () => {
    const f = seed({ tenant: { ai_enabled: false } });
    await stop(f);
    nothingSent();
    expect(state(f).meta.wa_request).toBeUndefined();
    expect(await sweepPersonRequests(Date.now() + 10 * 60_000, f.db as never)).toBe(0);
    nothingSent();
  });

  it("a chat the AI still covers is untouched", async () => {
    const f = seed();
    expect(await stop(f)).toEqual({ stopped: 0, flagged: 0 });
    expect(state(f)).toMatchObject({ ai_autonomy: "autonomous", meta: {} });
    expect(notify).not.toHaveBeenCalled();
  });

  it("a chat someone owns is untouched, even with every switch off", async () => {
    vi.stubEnv("INBOX_WHATSAPP_AI_ENABLED", "");
    const f = seed({ chats: [chat("c1", { assignee_type: "human", assigned_to_user_id: "u1", ai_autonomy: "autonomous" }), chat("c2", { ai_autonomy: "off" })] });
    expect(await stop(f)).toEqual({ stopped: 0, flagged: 0 });
    expect(state(f, "c1")).toMatchObject({ ai_autonomy: "autonomous", assigned_to_user_id: "u1" });
  });

  it("only the chats that are no longer covered change: one number off the list, one still on it", async () => {
    const f = seed({ chats: [chat("c1"), chat("c2", { external_contact_id: "9779800000002" })], messages: [student("c1", 5 * 60_000), student("c2", 5 * 60_000)] });
    expect(await stop(f)).toEqual({ stopped: 1, flagged: 1 });
    expect(state(f, "c1").ai_autonomy).toBe("autonomous");
    expect(state(f, "c2").ai_autonomy).toBe("off");
  });

  it("website chats and other providers are not touched", async () => {
    vi.stubEnv("INBOX_WHATSAPP_AI_ENABLED", "");
    const f = seed({ chats: [chat("web", { provider: "chatwoot" }), chat("c1")] });
    await stop(f);
    expect(state(f, "web").ai_autonomy).toBe("autonomous");
  });

  it("another company's chats follow their own company's switches", async () => {
    const f = seed({
      chats: [chat("c1"), chat("c9", { tenant_id: "t2", channel_id: "ch9" })],
      extra: { inbox_channels: [{ id: "ch9", tenant_id: "t2", provider: "whatsapp", status: "active", meta: on() }], tenants: [{ id: "t2", ai_enabled: false, industry_id: "education_consultancy" }] },
      messages: [student("c1", 5 * 60_000)],
    });
    expect(await stop(f)).toMatchObject({ stopped: 1 });
    expect(state(f, "c1").ai_autonomy).toBe("autonomous");
    expect(state(f, "c9").ai_autonomy).toBe("off");
  });

  it("when a switch can't be read, nothing is concluded", async () => {
    const f = fakeSupabase({ conversations: [chat("c1")], inbox_channels: [], tenants: [], messages: [] }, { fail: (call) => (call.table === "tenants" ? "boom" : null) });
    expect(await stopWhatsappAiWhereNotCovered(f.db as never)).toEqual({ stopped: 0, flagged: 0 });
    expect(state(f as never)).toMatchObject({ ai_autonomy: "autonomous" });
  });

  it("a student's old message (over a day) is not flagged; the chat is still set to AI off", async () => {
    const f = seed({ tenant: { ai_enabled: false }, messages: [student("c1", 30 * 3600_000)] });
    expect(await stop(f)).toEqual({ stopped: 1, flagged: 0 });
  });

  it("STOP typed last: the chat goes off, nobody is alerted", async () => {
    const f = seed({ tenant: { ai_enabled: false }, messages: [student("c1", 60_000, "STOP")] });
    expect(await stop(f)).toEqual({ stopped: 1, flagged: 0 });
  });

  it("running twice does nothing the second time", async () => {
    const f = seed({ tenant: { ai_enabled: false } });
    await stop(f);
    notify.mockClear();
    expect(await stop(f)).toEqual({ stopped: 0, flagged: 0 });
    expect(notify).not.toHaveBeenCalled();
  });
});
