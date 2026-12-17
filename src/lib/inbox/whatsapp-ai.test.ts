// @vitest-environment node
//
// EDGEX-291: the AI replying on WhatsApp. Real sendMessage() and real STOP check, an in-memory database, a mocked WhatsApp
// adapter and a fake answer service. No network. The race tests change the chat row from inside the fake database, in the
// instant before the statement under test runs.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";
import { resolvePermissions } from "@/lib/api/permissions";

const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown, order: [] as string[], logs: [] as unknown[] }));
const { adapterSend, notify, audit } = vi.hoisted(() => ({ adapterSend: vi.fn(), notify: vi.fn(), audit: vi.fn() }));

vi.mock("@/lib/api/auth", () => ({
  authenticateRequest: async () => state.auth,
  requireAdmin: (a: { role: string }) => a.role === "owner" || a.role === "admin",
}));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: async () => state.db, createClient: async () => state.db }));
vi.mock("@/lib/logger", () => {
  const record = (...args: unknown[]) => void state.logs.push(args);
  const logger = { info: record, warn: record, error: record, debug: record };
  return { logger, createRequestLogger: () => logger };
});
vi.mock("./crypto", () => ({ decryptToken: (t: string) => t, encryptToken: (t: string) => t }));
vi.mock("./adapters", () => ({
  getAdapter: () => ({ capabilities: { requiresTemplateOutsideWindow: true, sessionWindowHours: 24 }, sendMessage: adapterSend }),
}));
vi.mock("@/lib/notifications", () => ({
  NotificationTypes: {},
  upsertThreadNotification: notify,
  createNotification: vi.fn(),
  createNotificationsExcept: vi.fn(),
  getTenantAdminRecipients: async () => ["admin-1"],
}));
vi.mock("@/lib/api/audit", () => ({ createAuditLog: audit, emitEvent: vi.fn() }));
vi.mock("@/lib/leads/visibility-query", () => ({
  visibleLeadsBase: (clients: { service: { from: (t: string) => { select: () => { eq: (c: string, v: unknown) => unknown } } } }, tenantId: string, scope: { userId: string }) => ({
    select: () => (clients.service.from("leads").select().eq("tenant_id", tenantId) as { eq: (c: string, v: unknown) => unknown }).eq("assigned_to", scope.userId),
  }),
}));

import {
  runWhatsappAiReply, judgeServiceReply, askService, sweepWhatsappAi, resetSweepMemory, resumeAiAfterStart, initialWhatsappAi,
  studentMessage, FIRST_REPLY_LINE, type Cause, type ServiceVerdict, type WhatsappAiDeps,
} from "./whatsapp-ai";
import { parseWhatsappAiSettings, readWhatsappAiConfig, whatsappAiEnv, channelCoversContact } from "./whatsapp-ai-config";
import { sweepPersonRequests, ASKED_MESSAGE } from "./whatsapp-person-request";
import { sendMessage } from "./send-message";
import { processInboundEventsByIds } from "./process-inbound";
import { GET as giveBackAllowed, POST as giveBack } from "@/app/(main)/api/v1/inbox/conversations/[id]/give-back/route";
import { PATCH as patchChannel } from "@/app/(main)/api/v1/inbox/channels/[id]/route";
import { GET as listChannels } from "@/app/(main)/api/v1/inbox/channels/route";

const T = "t1";
const PHONE = "9779800000001";
const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const ADMIN = "33333333-3333-4333-8333-333333333333";
const SITE = "admizz-test";
const HOST = "admizzeducation.com";
const MIN = 60_000, HOUR = 3600_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const PAGE = "https://admizzeducation.com/answers/uk-student-visa-fee-nepal";
const ANSWER = "From Admizz's website:\nUK Student Visa Fee\nThe UK student visa fee is GBP 558.";
const KB: ServiceVerdict = { ok: true, basis: "kb", answer: ANSWER, sources: [{ title: "UK Student Visa Fee", url: PAGE }] };

type Row = Record<string, unknown>;
const on = () => ({ accept_required: true, whatsapp_ai: { mode: "test", siteId: SITE, siteHost: HOST, testNumbers: [PHONE] } });
const student = (id: string, msAgo: number, text: string | null = "What is the UK visa fee?", over: Row = {}): Row => ({
  id, tenant_id: T, conversation_id: "c1", channel_id: "ch1", direction: "inbound", author_type: "customer", content_text: text, attachments: [],
  status: "received", created_at: ago(msAgo), provider_timestamp: ago(msAgo), ...over,
});
const ours = (id: string, msAgo: number, author: string, text: string, over: Row = {}): Row => ({
  id, tenant_id: T, conversation_id: "c1", channel_id: "ch1", direction: "outbound", author_type: author, content_text: text, attachments: [],
  status: "sent", created_at: ago(msAgo), queued_at: ago(msAgo), provider_message_id: `wamid.${id}`, ...over,
});

let hook: ((call: FakeCall) => void) | null = null;
function seed(o: { chat?: Row; channel?: Row; tenant?: Row; messages?: Row[]; stopped?: boolean; extra?: Record<string, Row[]> } = {}) {
  const chat: Row = {
    id: "c1", tenant_id: T, channel_id: "ch1", provider: "whatsapp", external_contact_id: PHONE, contact_phone: `+${PHONE}`, contact_display_name: "Sita",
    status: "open", assignee_type: "unassigned", assigned_to_user_id: null, ai_autonomy: "autonomous", lead_id: null, unread_count: 0, meta: {},
    last_message_at: ago(5_000), last_message_direction: "inbound", inbox_channels: { accept_required: true }, ...o.chat,
  };
  const f = fakeSupabase({
    conversations: [chat, ...(o.extra?.conversations ?? [])],
    inbox_channels: [{ id: "ch1", tenant_id: T, provider: "whatsapp", external_account_id: "763", display_name: "Admizz", access_token: "tok", status: "active", meta: on(), ...o.channel }, ...(o.extra?.inbox_channels ?? [])],
    tenants: [{ id: T, ai_enabled: true, industry_id: "education_consultancy", ...o.tenant }, ...(o.extra?.tenants ?? [])],
    messages: [...(o.messages ?? [student("m1", 5_000)]), ...(o.extra?.messages ?? [])],
    inbox_opt_outs: o.stopped ? [{ id: "o1", tenant_id: T, provider: "whatsapp", contact_key: PHONE, automated_stopped_at: ago(MIN), marketing_stopped_at: ago(MIN), last_command: "stop", last_command_at: ago(MIN) }] : [],
    tenant_users: [{ tenant_id: T, user_id: U1, role: "staff", suspended_at: null, positions: null }, { tenant_id: T, user_id: U2, role: "staff", suspended_at: null, positions: null }],
    leads: o.extra?.leads ?? [], tasks: [], events: o.extra?.events ?? [],
  }, { stamp: true, fail: (call) => { hook?.(call); return null; } });
  state.db = { ...f.db, auth: { admin: { getUserById: async () => ({ data: { user: { user_metadata: { name: "Nisha" } } } }) } } };
  return f;
}
type F = ReturnType<typeof seed>;
const chat = (f: F) => f.tables.conversations[0] as Row & { meta: Row };
const sent = () => adapterSend.mock.calls.map((c) => (c[2] as { text?: string }).text);
const ask = vi.fn<WhatsappAiDeps["ask"]>();
const deps = (over: Partial<WhatsappAiDeps> = {}): WhatsappAiDeps => ({
  db: async () => state.db as never,
  ask,
  send: ({ tenantId, conversationId, content, aiMetadata }) => sendMessage({ tenantId, conversationId, content, author: { type: "ai_agent", aiMetadata } }),
  now: () => Date.now(),
  sleep: async () => {},
  ...over,
});
const run = (over: Partial<WhatsappAiDeps> = {}) => runWhatsappAiReply({ tenantId: T, conversationId: "c1" }, deps(over));
/** Runs `change` in the instant before the last check's conditional write executes. */
function beforeTheLastCheck(f: F, change: (row: Row) => void) {
  hook = (call) => {
    const p = call.payload as Row | undefined;
    if (call.table === "conversations" && call.op === "update" && (p?.meta as Row | undefined)?.wa_ai_reply_to) {
      hook = null;
      change(f.tables.conversations[0]);
    }
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  hook = null;
  state.order.length = 0;
  state.logs.length = 0;
  resetSweepMemory();
  vi.stubEnv("INBOX_WHATSAPP_AI_ENABLED", "true");
  vi.stubEnv("ZUNKIREE_SEARCH_URL", "https://search.test");
  vi.stubEnv("ZUNKIREE_SEARCH_KEY", "k");
  vi.stubEnv("INBOX_WHATSAPP_ENABLED", "true");
  ask.mockResolvedValue(KB);
  notify.mockImplementation(async () => void state.order.push("alert"));
  adapterSend.mockImplementation(async () => {
    state.order.push("message");
    return { providerMessageId: `wamid.out.${adapterSend.mock.calls.length}`, sentAt: new Date().toISOString() };
  });
});
afterEach(() => vi.unstubAllEnvs());

const silent = async () => {
  expect(await run()).toEqual({ done: "nothing" });
  expect(ask).not.toHaveBeenCalled();
  expect(adapterSend).not.toHaveBeenCalled();
  expect(notify).not.toHaveBeenCalled();
};

describe("a good answer", () => {
  it("sends the website's words, the page link and, the first time, the AI line", async () => {
    const f = seed();
    expect(await run()).toEqual({ done: "answered" });
    expect(sent()).toEqual([`${ANSWER}\n${PAGE}\n${FIRST_REPLY_LINE}`]);
    const row = f.tables.messages.find((m) => m.author_type === "ai_agent")!;
    expect(row.ai_metadata).toMatchObject({ source: "whatsapp_ai", kind: "answer", basis: "kb", site_id: SITE, reply_to: "m1", sources: [{ url: PAGE }] });
  });
  it("leaves the AI line off after the first AI message in the chat", async () => {
    seed({ messages: [student("m2", 5_000), ours("a1", 40 * MIN, "ai_agent", "earlier", { ai_metadata: { source: "whatsapp_ai", reply_to: "m1" } }), student("m1", 41 * MIN)] });
    await run();
    expect(sent()).toEqual([`${ANSWER}\n${PAGE}`]);
  });
  it("small talk has no link", async () => {
    seed();
    ask.mockResolvedValue({ ok: true, basis: "smalltalk", answer: "Hello! I'm Admizz's AI assistant. What would you like to know?", sources: [] });
    await run();
    expect(sent()).toEqual([`Hello! I'm Admizz's AI assistant. What would you like to know?\n${FIRST_REPLY_LINE}`]);
  });
  it("sends history as user and assistant, without team notes, automatic messages or STOP confirmations", async () => {
    seed({ messages: [
      student("m3", 5_000, "And for Canada?"),
      ours("note", 20 * MIN, "system", "Nisha accepted this chat", { queued_at: null, provider_message_id: null }),
      ours("auto", 21 * MIN, "system", "All our counselors are busy right now."),
      ours("conf", 22 * MIN, "ai_agent", "Automatic replies are back on.", { ai_metadata: { source: "opt_out" } }),
      ours("h1", 23 * MIN, "human_agent", "Happy to help."),
      ours("a1", 24 * MIN, "ai_agent", "The UK fee is GBP 558.", { ai_metadata: { source: "whatsapp_ai", reply_to: "m1" } }),
      student("m1", 25 * MIN, "x".repeat(1200)),
    ] });
    await run();
    expect(ask).toHaveBeenCalledWith({ siteId: SITE, siteHost: HOST, conversationId: "c1", question: "And for Canada?", history: [
      { role: "user", content: "x".repeat(1000) }, { role: "assistant", content: "The UK fee is GBP 558." }, { role: "assistant", content: "Happy to help." },
    ] });
  });
  it("sends at most six earlier messages, the newest ones", async () => {
    seed({ messages: [student("m9", 5_000, "now"), ...Array.from({ length: 9 }, (_, i) => ours(`h${i}`, (i + 20) * MIN, "human_agent", `line ${i}`))] });
    await run();
    expect(ask.mock.calls[0][0].history.map((h) => h.content)).toEqual(["line 5", "line 4", "line 3", "line 2", "line 1", "line 0"]);
  });
});

// ── 1. the switches ──────────────────────────────────────────────────────────────────────────────────────────────────

describe("each switch off, one at a time: no request and no message", () => {
  it("the server switch", async () => {
    seed();
    vi.stubEnv("INBOX_WHATSAPP_AI_ENABLED", "");
    await silent();
  });
  it("the website chat's switch alone turns nothing on", async () => {
    seed();
    vi.stubEnv("INBOX_WHATSAPP_AI_ENABLED", "");
    vi.stubEnv("INBOX_AI_REPLY_ENABLED", "true");
    expect(whatsappAiEnv()).toBeNull();
    await silent();
  });
  it.each(["ZUNKIREE_SEARCH_URL", "ZUNKIREE_SEARCH_KEY"])("%s missing", async (name) => {
    seed();
    vi.stubEnv(name, "");
    await silent();
  });
  it.each([
    ["channel mode off", { accept_required: true, whatsapp_ai: { mode: "off", siteId: SITE, siteHost: HOST, testNumbers: [PHONE] } }],
    ["no channel setting at all", { accept_required: true }],
    ["a mode that doesn't exist", { accept_required: true, whatsapp_ai: { mode: "everyone", siteId: SITE, siteHost: HOST, testNumbers: [PHONE] } }],
    ["no site id", { accept_required: true, whatsapp_ai: { mode: "test", siteId: "", testNumbers: [PHONE] } }],
    ["no numbers", { accept_required: true, whatsapp_ai: { mode: "test", siteId: SITE, siteHost: HOST, testNumbers: [] } }],
    ["an odd entry among the numbers", { accept_required: true, whatsapp_ai: { mode: "test", siteId: SITE, siteHost: HOST, testNumbers: [PHONE, "*"] } }],
    ["accept_required off", { whatsapp_ai: { mode: "test", siteId: SITE, siteHost: HOST, testNumbers: [PHONE] } }],
  ])("%s", async (_name, meta) => {
    seed({ channel: { meta } });
    await silent();
  });
  it.each(["disconnected", "error", "pending"])("channel %s", async (status) => {
    seed({ channel: { status } });
    await silent();
  });
  it("the company's AI off", async () => {
    seed({ tenant: { ai_enabled: false } });
    await silent();
  });
  it("not an education company", async () => {
    seed({ tenant: { industry_id: "it_agency" } });
    await silent();
  });
  it.each([
    ["a number that isn't listed", "9779800000002"],
    ["the same last 10 digits with another country code", "919800000001"],
    ["the listed number without its country code", "9800000001"],
    ["the listed number with something in front", "09779800000001"],
    ["a WhatsApp user id instead of a number", "NP.9779800000001"],
  ])("%s", async (_name, external) => {
    seed({ chat: { external_contact_id: external, contact_phone: null } });
    await silent();
  });
  it("is matched on the number a reply goes to, not on another number stored on the chat", async () => {
    seed({ chat: { external_contact_id: "9779811111111", contact_phone: `+${PHONE}` } });
    await silent();
  });
  it("there is no value that means everyone", () => {
    for (const mode of ["on", "all", "everyone", "live", true]) {
      expect(readWhatsappAiConfig({ whatsapp_ai: { mode, siteId: SITE, siteHost: HOST, testNumbers: [PHONE] } }).mode).toBe("off");
      expect(parseWhatsappAiSettings({ mode, siteId: SITE, siteHost: HOST, testNumbers: [PHONE] }).ok).toBe(false);
    }
    expect(channelCoversContact({ status: "active", meta: { accept_required: true, whatsapp_ai: { mode: "test", siteId: SITE, siteHost: HOST, testNumbers: [] } } }, PHONE)).toBe(false);
  });
});

// ── 2. step 1: the chat ──────────────────────────────────────────────────────────────────────────────────────────────

describe("step 1: one condition at a time", () => {
  it.each([
    ["the chat is closed", { status: "closed" }],
    ["the chat is snoozed", { status: "snoozed" }],
    ["the AI is off", { ai_autonomy: "off" }],
    ["the AI is on suggest", { ai_autonomy: "suggest" }],
    ["someone owns the chat", { assignee_type: "human", assigned_to_user_id: U1 }],
    ["it is waiting for a person", { meta: { needs_human: { at: ago(MIN), reason: "asked_for_person" } } }],
  ])("%s", async (_name, over) => {
    seed({ chat: over });
    await silent();
  });
  it("STOP is set", async () => {
    seed({ stopped: true });
    await silent();
  });
  it("STOP can't be read", async () => {
    seed();
    const db = state.db as { from: (t: string) => unknown };
    state.db = { ...db, from: (t: string) => { if (t === "inbox_opt_outs") throw new Error("db down"); return db.from(t); } };
    await silent();
  });
  it.each([
    ["the AI wrote last", ours("a1", 2_000, "ai_agent", "done", { ai_metadata: { source: "whatsapp_ai", reply_to: "m1" } })],
    ["a counselor wrote last", ours("h1", 2_000, "human_agent", "hi")],
    ["an automatic message was last", ours("s1", 2_000, "system", "All our counselors are busy.")],
  ])("%s", async (_name, newest) => {
    seed({ messages: [newest, student("m1", 5_000)] });
    await silent();
  });
  it("a team note or a message that failed to send doesn't count as having answered", async () => {
    seed({ messages: [ours("note", 1_000, "system", "Nisha handed this chat over", { queued_at: null, provider_message_id: null }), ours("f", 2_000, "human_agent", "oops", { status: "failed", provider_message_id: null }), student("m1", 5_000)] });
    expect(await run()).toEqual({ done: "answered" });
  });
});

describe("step 3: what the question is", () => {
  it("three quick messages are one question", async () => {
    seed({ messages: [student("m3", 3_000, "for masters"), student("m2", 6_000, "in the UK"), student("m1", 9_000, "what is the fee")] });
    await run();
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][0].question).toBe("what is the fee\nin the UK\nfor masters");
    expect(adapterSend).toHaveBeenCalledTimes(1);
  });
  it("only the last ten minutes count, but the newest message always does", async () => {
    seed({ messages: [student("m2", 5_000, "what is the fee"), student("m1", 11 * MIN, "an old question from before")] });
    await run();
    expect(ask.mock.calls[0][0].question).toBe("what is the fee");
    ask.mockClear();
    seed({ messages: [student("m9", 25 * MIN, "a question the server missed")] });
    // still under the half hour after which it is a person's
    await run();
    expect(ask.mock.calls[0][0].question).toBe("a question the server missed");
  });
  it("500 characters is asked; 501 goes to a counselor without asking", async () => {
    seed({ messages: [student("m1", 5_000, "a".repeat(500))] });
    expect(await run()).toEqual({ done: "answered" });
    ask.mockClear();
    seed({ messages: [student("m1", 5_000, "a".repeat(501))] });
    expect(await run()).toEqual({ done: "handed_over", cause: "too_long" });
    expect(ask).not.toHaveBeenCalled();
  });
  it.each([
    ["in one of several messages", [student("m2", 3_000, "what is the fee"), student("m1", 6_000, "counselor please")]],
    ["only when the messages are read together", [student("m2", 3_000, "to a counselor"), student("m1", 6_000, "can I talk")]],
    ["in the caption of a photo", [student("m1", 6_000, "talk to a human", { attachments: [{ type: "image" }] })]],
  ])("a request for a person %s is handed over without asking the service", async (_name, messages) => {
    seed({ messages });
    expect(await run()).toEqual({ done: "handed_over", cause: "asked_for_person" });
    expect(ask).not.toHaveBeenCalled();
  });
  it("a photo with a question in its caption is answered", async () => {
    seed({ messages: [student("m1", 6_000, "is this IELTS score enough for the UK?", { attachments: [{ type: "image" }] })] });
    expect(await run()).toEqual({ done: "answered" });
  });
});

// ── step 4: limits ───────────────────────────────────────────────────────────────────────────────────────────────────

describe("step 4: limits", () => {
  const earlier = (n: number, msAgo: number, status = "sent") => Array.from({ length: n }, (_, i) => ours(`a${i}-${msAgo}`, msAgo + i * 1000, "ai_agent", "x", { status, ai_metadata: { source: "whatsapp_ai", reply_to: `q${i}` } }));
  it("9 in the last hour is fine, 10 hands over", async () => {
    seed({ messages: [student("m1", 5_000), ...earlier(9, 10 * MIN)] });
    expect(await run()).toEqual({ done: "answered" });
    seed({ messages: [student("m1", 5_000), ...earlier(10, 10 * MIN)] });
    expect(await run()).toEqual({ done: "handed_over", cause: "limit" });
  });
  it("29 in a day is fine, 30 hands over", async () => {
    seed({ messages: [student("m1", 5_000), ...earlier(29, 5 * HOUR)] });
    expect(await run()).toEqual({ done: "answered" });
    seed({ messages: [student("m1", 5_000), ...earlier(30, 5 * HOUR)] });
    expect(await run()).toEqual({ done: "handed_over", cause: "limit" });
  });
  it("replies that failed to send don't count", async () => {
    seed({ messages: [student("m1", 5_000), ...earlier(12, 10 * MIN, "failed")] });
    expect(await run()).toEqual({ done: "answered" });
  });
});

// ── 2 and 7. step 6: trust nothing ───────────────────────────────────────────────────────────────────────────────────

const stream = (event: unknown) => `data: ${JSON.stringify(event)}\n\n`;
const good = { type: "done", site_id: SITE, answer: ANSWER, needs_human: false, needs_human_reason: null, answer_basis: "kb", sources: [{ title: "Fee", url: PAGE }] };

describe("step 6: what comes back from the service", () => {
  it("a proper answer is used", () => {
    expect(judgeServiceReply(stream(good), SITE, HOST)).toEqual({ ok: true, basis: "kb", answer: ANSWER, sources: [{ title: "Fee", url: PAGE }] });
    expect(judgeServiceReply(stream({ ...good, answer_basis: "smalltalk", answer: "Hello!", sources: [] }), SITE, HOST)).toMatchObject({ ok: true, basis: "smalltalk" });
  });
  it.each([
    ["another site's id", { ...good, site_id: "someone-else" }],
    ["no site id", { ...good, site_id: undefined }],
    ["kb without a source", { ...good, sources: [] }],
    ["kb with no sources field", { ...good, sources: undefined }],
    ["an http source", { ...good, sources: [{ title: "Fee", url: "http://admizzeducation.com/x" }] }],
    ["a second source that is http", { ...good, sources: [{ url: PAGE }, { url: "http://evil.test" }] }],
    ["a source with a login in it", { ...good, sources: [{ url: "https://user:pw@evil.test/" }] }],
    ["a javascript: source", { ...good, sources: [{ url: "javascript:alert(1)" }] }],
    ["missing needs_human", { ...good, needs_human: undefined }],
    ["needs_human as the word false", { ...good, needs_human: "false" }],
    ["needs_human as 0", { ...good, needs_human: 0 }],
    ["an empty answer", { ...good, answer: "   " }],
    ["no answer field", { ...good, answer: undefined }],
    ["an answer that isn't text", { ...good, answer: { text: "hi" } }],
    ["an enormous answer", { ...good, answer: "a".repeat(2001) }],
    ["an unknown basis", { ...good, answer_basis: "general" }],
    ["no basis", { ...good, answer_basis: undefined }],
    ["not a done event", { ...good, type: "token" }],
  ])("%s is never sent", async (_name, event) => {
    seed();
    ask.mockResolvedValue(judgeServiceReply(stream(event), SITE, HOST));
    const result = await run();
    expect(result.done).toBe("handed_over");
    expect(sent()).toEqual([studentMessage((result as { cause: Cause }).cause, "")]);
  });
  it.each(["", "not a stream", "data: {broken\n", stream(good) + stream(good)])("a body that isn't exactly one answer (%#) is unavailable", (body) => {
    expect(judgeServiceReply(body, SITE, HOST)).toEqual({ ok: false, cause: "unavailable" });
  });
  it.each(["sensitive", "language", "out_of_knowledge", "unavailable", "asked_for_person"])("needs_human with %s hands over with that cause", (reason) => {
    expect(judgeServiceReply(stream({ ...good, needs_human: true, needs_human_reason: reason }), SITE, HOST)).toEqual({ ok: false, cause: reason });
  });
  it.each(["limit", "made_up", null, 7])("needs_human with a reason we don't know (%s) is out_of_knowledge", (reason) => {
    expect(judgeServiceReply(stream({ ...good, needs_human: true, needs_human_reason: reason }), SITE, HOST)).toEqual({ ok: false, cause: "out_of_knowledge" });
  });
});

describe("the request to the service", () => {
  const input = { siteId: SITE, siteHost: HOST, conversationId: "c1", question: "fee?", history: [{ role: "user" as const, content: "hi" }] };
  const env = { url: "https://search.test", key: "k" };
  it("goes once, to the WhatsApp channel, with the key, the chat id and a time limit", async () => {
    const fetchImpl = vi.fn(async () => new Response(stream(good)));
    expect(await askService(env, input, fetchImpl as never)).toMatchObject({ ok: true });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://search.test/api/v1/query/stream");
    expect(init.headers).toMatchObject({ "X-EdgeX-Key": "k" });
    expect(JSON.parse(init.body as string)).toEqual({ site_id: SITE, session_id: "c1", question: "fee?", channel: "whatsapp", history: input.history });
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });
  it.each([401, 403, 422, 429, 500, 503])("a %i is unavailable, with no second try", async (status) => {
    const fetchImpl = vi.fn(async () => new Response(stream(good), { status }));
    expect(await askService(env, input, fetchImpl as never)).toEqual({ ok: false, cause: "unavailable" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
  it.each([["a timeout", new DOMException("t", "TimeoutError")], ["a network error", new TypeError("fetch failed")]])("%s is unavailable", async (_name, err) => {
    expect(await askService(env, input, (async () => { throw err; }) as never)).toEqual({ ok: false, cause: "unavailable" });
  });
});

// ── 2. step 8: the last check ────────────────────────────────────────────────────────────────────────────────────────

describe("step 8: the last check, one condition at a time, each changed in the instant before it", () => {
  it.each([
    ["a counselor accepted", { assignee_type: "human", assigned_to_user_id: U1, ai_autonomy: "autonomous" }],
    ["the AI was switched off", { ai_autonomy: "off" }],
    ["the chat was closed", { status: "closed" }],
    ["the student started waiting for a person", { meta: { needs_human: { at: ago(0), reason: "asked_for_person" } } }],
  ])("%s: nothing is sent", async (_name, change) => {
    const f = seed();
    beforeTheLastCheck(f, (row) => Object.assign(row, change));
    expect(await run()).toEqual({ done: "nothing" });
    expect(adapterSend).not.toHaveBeenCalled();
    expect(f.tables.messages.filter((m) => m.direction === "outbound")).toHaveLength(0);
  });
  it.each([
    ["the admin switched the channel off", { accept_required: true, whatsapp_ai: { mode: "off", siteId: SITE, siteHost: HOST, testNumbers: [PHONE] } }],
    ["the admin took the number off the list", { accept_required: true, whatsapp_ai: { mode: "test", siteId: SITE, siteHost: HOST, testNumbers: ["9779800000002"] } }],
  ])("%s after the answer came back: nothing is sent", async (_name, meta) => {
    const f = seed();
    let reads = 0;
    hook = (call) => {
      // the third read of the channel is the last check's own
      if (call.table === "inbox_channels" && call.op === "select" && ++reads === 3) f.tables.inbox_channels[0].meta = meta;
    };
    expect(await run()).toEqual({ done: "nothing" });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(adapterSend).not.toHaveBeenCalled();
  });
  it("the last check is the statement right before the send", async () => {
    const f = seed();
    let callsAtSend: FakeCall[] = [];
    await run({ send: async (input) => { callsAtSend = [...f.calls]; return deps().send(input); } });
    expect(callsAtSend.at(-1)).toMatchObject({ table: "conversations", op: "update", payload: { ai_autonomy: "autonomous" } });
  });
});

// ── 3. Accept, 4. STOP ───────────────────────────────────────────────────────────────────────────────────────────────

describe("a counselor accepts", () => {
  it("while the AI is thinking: nothing is sent, nobody is alerted", async () => {
    const f = seed();
    ask.mockImplementation(async () => {
      Object.assign(chat(f), { assignee_type: "human", assigned_to_user_id: U1, ai_autonomy: "off" });
      return KB;
    });
    expect(await run()).toEqual({ done: "nothing" });
    expect(adapterSend).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });
  it("while the AI is thinking and the service fails: no hand-over either", async () => {
    const f = seed();
    ask.mockImplementation(async () => {
      Object.assign(chat(f), { assignee_type: "human", assigned_to_user_id: U1, ai_autonomy: "off" });
      return { ok: false, cause: "unavailable" };
    });
    expect(await run()).toEqual({ done: "nothing" });
    expect(adapterSend).not.toHaveBeenCalled();
  });
  it("between the last check and the send: the one message already on its way, and no more", async () => {
    const f = seed();
    await run({ send: async (input) => { Object.assign(chat(f), { assignee_type: "human", assigned_to_user_id: U1, ai_autonomy: "off" }); return deps().send(input); } });
    expect(adapterSend).toHaveBeenCalledTimes(1);
    f.tables.messages.push(student("m2", -1_000, "one more question"));
    expect(await run()).toEqual({ done: "nothing" });
    expect(adapterSend).toHaveBeenCalledTimes(1);
  });
});

describe("STOP", () => {
  const stop = (f: F) => {
    chat(f).ai_autonomy = "off";
    f.tables.inbox_opt_outs.push({ id: "o1", tenant_id: T, provider: "whatsapp", contact_key: PHONE, automated_stopped_at: ago(0), marketing_stopped_at: ago(0) });
  };
  it("typed while the AI is thinking: nothing is sent", async () => {
    const f = seed();
    ask.mockImplementation(async () => { stop(f); return KB; });
    expect(await run()).toEqual({ done: "nothing" });
    expect(adapterSend).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });
  it("saved after the last check: sendMessage's own check still holds the answer back", async () => {
    const f = seed();
    await run({ send: async (input) => { stop(f); return deps().send(input); } });
    expect(adapterSend).not.toHaveBeenCalled();
  });
});

describe("START brings the AI back only when it should", () => {
  const off = { ai_autonomy: "off" };
  it("yes: nobody has the chat, it isn't waiting, the switches cover it", async () => {
    const f = seed({ chat: off });
    expect(await resumeAiAfterStart(state.db as never, T, "c1")).toBe(true);
    expect(chat(f).ai_autonomy).toBe("autonomous");
    expect(chat(f).meta.wa_ai_since).toEqual(expect.any(String));
  });
  it.each([
    ["someone owns the chat", { chat: { ...off, assignee_type: "human", assigned_to_user_id: U1 } }],
    ["the student is waiting for a person", { chat: { ...off, meta: { needs_human: { at: ago(MIN), reason: "asked_for_person" } } } }],
    ["the chat is closed", { chat: { ...off, status: "closed" } }],
    ["the channel switch is off", { chat: off, channel: { meta: { accept_required: true } } }],
    ["the number isn't listed", { chat: { ...off, external_contact_id: "9779800000002", contact_phone: null } }],
    ["the company's AI is off", { chat: off, tenant: { ai_enabled: false } }],
    ["a STOP is still set", { chat: off, stopped: true }],
  ])("no: %s", async (_name, o) => {
    const f = seed(o as never);
    expect(await resumeAiAfterStart(state.db as never, T, "c1")).toBe(false);
    expect(chat(f).ai_autonomy).toBe("off");
  });
  const event = (text: string) => ({
    id: "e1", tenant_id: T, type: "inbox.inbound_received", status: "pending", attempts: 0,
    payload: { channel_id: "ch1", tenant_id: T, provider: "whatsapp", external_contact_id: PHONE, contact_phone: `+${PHONE}`, provider_message_id: "wamid.in", provider_timestamp: new Date().toISOString(), content_text: text, attachments: [] },
  });
  it("through the real inbound path: a START that lifts a STOP switches it on", async () => {
    const f = seed({ chat: off, stopped: true, extra: { events: [event("START")] } });
    expect(await processInboundEventsByIds(["e1"])).toMatchObject({ processed: 1 });
    expect(chat(f).ai_autonomy).toBe("autonomous");
  });
  it("through the real inbound path: 'start' from someone who never stopped changes nothing", async () => {
    const f = seed({ chat: off, extra: { events: [event("START")] } });
    expect(await processInboundEventsByIds(["e1"])).toMatchObject({ processed: 1 });
    expect(chat(f).ai_autonomy).toBe("off");
  });
});

describe("a new chat", () => {
  const fresh = (over: Row = {}) => initialWhatsappAi(state.db as never, { tenantId: T, channelId: "ch1", externalContactId: PHONE, contactPhone: `+${PHONE}`, bsuid: null, leadId: null, ...over });
  it("from a listed number, with no lead: AI on", async () => {
    seed();
    expect(await fresh()).toBe("autonomous");
  });
  it("with a lead nobody has yet: AI on", async () => {
    seed({ extra: { leads: [{ id: "l1", tenant_id: T, assigned_to: null }] } });
    expect(await fresh({ leadId: "l1" })).toBe("autonomous");
  });
  it.each([
    ["its lead has a counselor", { extra: { leads: [{ id: "l1", tenant_id: T, assigned_to: U1 }] } }, { leadId: "l1" }],
    ["its lead can't be read", {}, { leadId: "missing" }],
    ["STOP is set", { stopped: true }, {}],
    ["the number isn't listed", {}, { externalContactId: "9779800000002", contactPhone: null }],
    ["the channel switch is off", { channel: { meta: { accept_required: true } } }, {}],
    ["the company's AI is off", { tenant: { ai_enabled: false } }, {}],
  ])("off when %s", async (_name, o, over) => {
    seed(o as never);
    expect(await fresh(over)).toBe("off");
  });
  it("off with the server switch off", async () => {
    seed();
    vi.stubEnv("INBOX_WHATSAPP_AI_ENABLED", "");
    expect(await fresh()).toBe("off");
  });
  it("through the real inbound path: the chat is created with the AI on", async () => {
    const f = seed({ extra: { events: [{ id: "e1", tenant_id: T, type: "inbox.inbound_received", status: "pending", attempts: 0, payload: { channel_id: "ch1", tenant_id: T, provider: "whatsapp", external_contact_id: PHONE, contact_phone: null, provider_message_id: "wamid.new", provider_timestamp: new Date().toISOString(), content_text: "hi", attachments: [] } }] } });
    f.tables.conversations.splice(0, 1);
    expect(await processInboundEventsByIds(["e1"])).toMatchObject({ processed: 1 });
    expect(f.tables.conversations[0]).toMatchObject({ provider: "whatsapp", ai_autonomy: "autonomous" });
  });
});

// ── 5. handing over ──────────────────────────────────────────────────────────────────────────────────────────────────

describe.each<[Cause, Row[], ServiceVerdict | null, string]>([
  ["asked_for_person", [student("m1", 5_000, "counselor please")], null, ASKED_MESSAGE],
  ["sensitive", [student("m1", 5_000)], { ok: false, cause: "sensitive" }, "I don't have a sure answer to that. I'm asking a counselor to join this chat."],
  ["out_of_knowledge", [student("m1", 5_000)], { ok: false, cause: "out_of_knowledge" }, "I don't have a sure answer to that. I'm asking a counselor to join this chat."],
  ["unavailable", [student("m1", 5_000)], { ok: false, cause: "unavailable" }, "Sorry, I can't answer right now. I'm asking a counselor to join this chat."],
  ["language", [student("m1", 5_000, "यूके जान कति खर्च लाग्छ?")], { ok: false, cause: "language" }, "यो प्रश्नको सही जवाफ हाम्रो काउन्सेलरले दिनुहुनेछ। म उहाँलाई यो च्याटमा बोलाउँदैछु।"],
  ["language", [student("m1", 5_000, "UK jana kati lagcha?")], { ok: false, cause: "language" }, "Yo prashna ko sahi jawaf hamro counselor le dinuhunechha. Ma uhalai yo chat ma bolaudaichhu."],
  ["file", [student("m1", 5_000, null, { attachments: [{ type: "audio" }] })], null, "Thanks for the file. I'm asking a counselor to look at it."],
  ["too_long", [student("m1", 5_000, "a".repeat(600))], null, "I don't have a sure answer to that. I'm asking a counselor to join this chat."],
  ["limit", [student("m1", 5_000), ...Array.from({ length: 10 }, (_, i) => ours(`a${i}`, 10 * MIN, "ai_agent", "x", { ai_metadata: { source: "whatsapp_ai" } }))], null, "Sorry, I can't answer right now. I'm asking a counselor to join this chat."],
])("hand-over: %s", (cause, messages, verdict, text) => {
  it("alerts first, then sends the one message, turns the AI off, and the five-minute step follows", async () => {
    const f = seed({ messages });
    if (verdict) ask.mockResolvedValue(verdict);
    expect(await run()).toEqual({ done: "handed_over", cause });
    expect(state.order).toEqual(["alert", "alert", "message"]);
    expect(sent()).toEqual([text]);
    expect(chat(f).ai_autonomy).toBe("off");
    expect(chat(f).meta).toMatchObject({ needs_human: cause === "asked_for_person" ? { reason: "asked_for_person" } : { reason: "out_of_knowledge", detail: cause }, wa_request: { state: "waiting" } });
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "inbox.whatsapp_ai_handover", changes: { cause: { old: null, new: cause } } }));
    for (const [alert] of notify.mock.calls) expect(JSON.stringify(alert)).not.toMatch(/website/i);

    adapterSend.mockClear();
    f.tables.messages.push(student("later", 1_000));
    expect(await sweepPersonRequests(Date.now() + 6 * MIN)).toBe(1);
    expect(f.tables.tasks).toHaveLength(1);
    expect(adapterSend).toHaveBeenCalledTimes(1);
  });
  it("still alerts when the message can't be sent", async () => {
    seed({ messages });
    if (verdict) ask.mockResolvedValue(verdict);
    adapterSend.mockRejectedValue(new Error("Meta is down"));
    expect(await run()).toEqual({ done: "handed_over", cause });
    expect(notify).toHaveBeenCalledTimes(2);
  });
});

describe("when sending the answer fails", () => {
  it("the chat is handed over", async () => {
    seed();
    adapterSend.mockRejectedValueOnce(new Error("Meta is down"));
    expect(await run()).toEqual({ done: "handed_over", cause: "unavailable" });
  });
});

// ── 6. one answer ────────────────────────────────────────────────────────────────────────────────────────────────────

describe("one answer per message", () => {
  it("running twice for the same message sends once", async () => {
    seed();
    expect(await run()).toEqual({ done: "answered" });
    expect(await run()).toEqual({ done: "nothing" });
    expect(adapterSend).toHaveBeenCalledTimes(1);
  });
  it("an answer to this message already exists (even if the clock makes it look older): no second one", async () => {
    seed({ messages: [student("m1", 5_000), ours("a1", 9_000, "ai_agent", "already", { ai_metadata: { source: "whatsapp_ai", reply_to: "m1" } })] });
    expect(await run()).toEqual({ done: "nothing" });
    expect(adapterSend).not.toHaveBeenCalled();
  });
  it("an earlier try at this message failed to send: a person, not another try", async () => {
    seed({ messages: [ours("a1", 2_000, "ai_agent", "x", { status: "failed", provider_message_id: null, ai_metadata: { source: "whatsapp_ai", reply_to: "m1" } }), student("m1", 5_000)] });
    expect(await run()).toEqual({ done: "handed_over", cause: "unavailable" });
  });
  it("the student writes while the AI is thinking: that answer is dropped and the whole thing is answered", async () => {
    const f = seed();
    ask.mockImplementationOnce(async () => {
      f.tables.messages.unshift(student("m2", -10, "and for Canada?"));
      return { ...KB, answer: "an answer to the first message only" };
    });
    expect(await run()).toEqual({ done: "answered" });
    expect(ask).toHaveBeenCalledTimes(2);
    expect(ask.mock.calls[1][0].question).toBe("What is the UK visa fee?\nand for Canada?");
    expect(sent().join()).not.toContain("first message only");
    expect(adapterSend).toHaveBeenCalledTimes(1);
  });
  it("the student keeps writing: after three fresh starts it goes to a counselor", async () => {
    const f = seed();
    let n = 2;
    ask.mockImplementation(async () => {
      f.tables.messages.unshift(student(`m${n}`, -10 * n, `message ${n}`));
      n++;
      return KB;
    });
    expect(await run()).toEqual({ done: "handed_over", cause: "unavailable" });
    expect(ask).toHaveBeenCalledTimes(4);
    expect(sent()).toEqual(["Sorry, I can't answer right now. I'm asking a counselor to join this chat."]);
  });
});

describe("found by attacking it", () => {
  it("a thumbs-up is not a file: nothing is sent and the AI stays on", async () => {
    const f = seed({ messages: [student("r1", 3_000, null), ours("a1", MIN, "ai_agent", "The fee is GBP 558.", { ai_metadata: { source: "whatsapp_ai", reply_to: "m0" } })] });
    expect(await run()).toEqual({ done: "nothing" });
    expect(adapterSend).not.toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
    expect(chat(f).ai_autonomy).toBe("autonomous");
  });
  it("a thumbs-up right after a question doesn't hide the question", async () => {
    seed({ messages: [student("r1", 2_000, null), student("m1", 5_000)] });
    expect(await run()).toEqual({ done: "answered" });
  });
  it.each([31 * MIN, 3 * HOUR])("a question sent %i ms ago but only saved now goes to a counselor, unasked", async (old) => {
    seed({ messages: [student("m1", 5_000, "What is the UK visa fee?", { provider_timestamp: ago(old) })] });
    expect(await run()).toEqual({ done: "handed_over", cause: "unavailable" });
    expect(ask).not.toHaveBeenCalled();
  });
  it("and one sent more than a day ago is left alone", async () => {
    seed({ messages: [student("m1", 5_000, "What is the UK visa fee?", { provider_timestamp: ago(25 * HOUR) })] });
    await silent();
  });
  it("two runs at the same moment (two servers during a deploy) send one answer", async () => {
    seed();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let n = 0;
    ask.mockImplementation(async () => {
      if (++n === 2) release();
      await gate;
      return KB;
    });
    const results = await Promise.all([run(), run()]);
    expect(results.map((r) => r.done).sort()).toEqual(["answered", "nothing"]);
    expect(adapterSend).toHaveBeenCalledTimes(1);
  });
});

// ── review round 1 ───────────────────────────────────────────────────────────────────────────────────────────────────

describe("a message saved while the previous answer is on its way out", () => {
  /** m1 is answered; `text` is saved after the last check and before sendMessage() inserts the outbound row. */
  const answeredWithGap = async (text: string) => {
    const f = seed();
    expect(await run({ send: async (input) => {
      f.tables.messages.unshift(student("m2", 0, text));
      await new Promise((r) => setTimeout(r, 15));
      return deps().send(input);
    } })).toEqual({ done: "answered" });
    f.tables.messages.sort((a, b) => Date.parse(String(b.created_at)) - Date.parse(String(a.created_at)));
    expect(f.tables.messages.map((m) => m.author_type)).toEqual(["ai_agent", "customer", "customer"]);
    ask.mockClear();
    adapterSend.mockClear();
    return f;
  };
  it("gets its own answer: only it is asked, and the first answer is in the history", async () => {
    await answeredWithGap("and for Canada?");
    expect(await run()).toEqual({ done: "answered" });
    expect(ask).toHaveBeenCalledTimes(1);
    expect(ask.mock.calls[0][0].question).toBe("and for Canada?");
    expect(ask.mock.calls[0][0].history).toEqual([
      { role: "user", content: "What is the UK visa fee?" },
      { role: "assistant", content: `${ANSWER}\n${PAGE}\n${FIRST_REPLY_LINE}` },
    ]);
    expect(adapterSend).toHaveBeenCalledTimes(1);
  });
  it("and after that nothing is owed: each message was answered once", async () => {
    const f = await answeredWithGap("and for Canada?");
    expect(await run()).toEqual({ done: "answered" });
    expect(await run()).toEqual({ done: "nothing" });
    expect(f.tables.messages.filter((m) => m.author_type === "ai_agent").map((m) => (m.ai_metadata as Row).reply_to)).toEqual(expect.arrayContaining(["m1", "m2"]));
    expect(adapterSend).toHaveBeenCalledTimes(1);
  });
  it("the restart pass finds it if the timer is lost", async () => {
    await answeredWithGap("and for Canada?");
    const schedule = vi.fn();
    expect(await sweepWhatsappAi(Date.now() + MIN, state.db as never, schedule, () => false)).toEqual({ restarted: 1, handedOver: 0 });
    expect(schedule).toHaveBeenCalledWith(T, "c1");
  });
  it("'counselor' in that gap is handed over", async () => {
    await answeredWithGap("counselor");
    expect(await run()).toEqual({ done: "handed_over", cause: "asked_for_person" });
    expect(ask).not.toHaveBeenCalled();
  });
  it("a counselor's message still ends the run, even after an answer with a message under it", async () => {
    seed({ messages: [ours("h1", 1_000, "human_agent", "I'll take this"), ours("a1", 2_000, "ai_agent", "x", { ai_metadata: { source: "whatsapp_ai", reply_to: "m1" } }), student("m2", 3_000), student("m1", 5_000)] });
    await silent();
  });
  it("so does an automatic message", async () => {
    seed({ messages: [ours("s1", 1_000, "system", "All our counselors are busy."), student("m2", 3_000), student("m1", 5_000)] });
    await silent();
  });
});

describe("a number taken off the list", () => {
  const OTHER = "9779800000002";
  const chatFor = (id: string, contact: string, over: Row = {}) => ({ id, tenant_id: T, channel_id: "ch1", provider: "whatsapp", external_contact_id: contact, status: "open", assignee_type: "unassigned", assigned_to_user_id: null, ai_autonomy: "autonomous", meta: {}, ...over });
  it("its chat goes to AI off; a listed number's chat and another company's are untouched", async () => {
    state.auth = { userId: ADMIN, tenantId: T, role: "admin", branchId: null, permissions: resolvePermissions("admin", null) };
    const f = seed({ extra: { conversations: [chatFor("kept", OTHER), chatFor("theirs", PHONE, { tenant_id: "t2" })] } });
    const res = await patchChannel(new Request("http://t/x", { method: "PATCH", body: JSON.stringify({ whatsapp_ai: { mode: "test", siteId: SITE, siteHost: HOST, testNumbers: [OTHER] } }) }) as never, { params: Promise.resolve({ id: "ch1" }) });
    expect(res.status).toBe(200);
    expect(Object.fromEntries(f.tables.conversations.map((c) => [c.id, c.ai_autonomy]))).toEqual({ c1: "off", kept: "autonomous", theirs: "autonomous" });
  });
});

describe("a closed chat", () => {
  const event = (over: Row = {}) => ({
    id: "e1", tenant_id: T, type: "inbox.inbound_received", status: "pending", attempts: 0,
    payload: { channel_id: "ch1", tenant_id: T, provider: "whatsapp", external_contact_id: PHONE, contact_phone: `+${PHONE}`, provider_message_id: "wamid.in", provider_timestamp: new Date().toISOString(), content_text: "What about Canada?", attachments: [], ...over },
  });
  const arrive = async (chatOver: Row, eventOver: Row = {}) => {
    const f = seed({ chat: chatOver, messages: [], extra: { events: [event(eventOver)] } });
    // only setTimeout is held: the reply's own 2-second timer must not fire into a later test
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      expect(await processInboundEventsByIds(["e1"])).toMatchObject({ processed: 1 });
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
    return chat(f).status;
  };
  it.each(["closed", "snoozed"])("%s, AI still on: opened again", async (status) => {
    expect(await arrive({ status })).toBe("open");
  });
  it.each<[string, Row]>([
    ["the AI is off", { status: "closed", ai_autonomy: "off" }],
    ["someone owns it", { status: "closed", assignee_type: "human", assigned_to_user_id: U1 }],
    ["the number isn't listed", { status: "closed", external_contact_id: "9779800000002", contact_phone: null }],
  ])("stays closed when %s", async (_name, over) => {
    expect(await arrive(over, over.external_contact_id ? { external_contact_id: "9779800000002", contact_phone: null } : {})).toBe("closed");
  });
  it("stays closed for a thumbs-up", async () => {
    expect(await arrive({ status: "closed" }, { content_text: null })).toBe("closed");
  });
  it("stays closed with the server switch off", async () => {
    vi.stubEnv("INBOX_WHATSAPP_AI_ENABLED", "");
    expect(await arrive({ status: "closed" })).toBe("closed");
  });
});

describe("a location, contact card or other message the AI can't read", () => {
  const unreadable = (id: string, msAgo: number, label: string) => student(id, msAgo, label, { interactive_reply: { kind: "unreadable", id: null, title: null } });
  it.each(["Location", "Contact card", "Message type not supported"])("%s goes to a counselor and the label is never sent to the service", async (label) => {
    seed({ messages: [unreadable("m1", 5_000, label)] });
    expect(await run()).toEqual({ done: "handed_over", cause: "file" });
    expect(ask).not.toHaveBeenCalled();
    expect(sent()).toEqual(["Thanks for the message. I'm asking a counselor to look at it."]);
    expect(JSON.stringify(notify.mock.calls)).not.toContain("sent a file");
  });
  it("a student who types the word Location is asking in words", async () => {
    seed({ messages: [student("m1", 5_000, "Location")] });
    expect(await run()).toEqual({ done: "answered" });
    expect(ask.mock.calls[0][0].question).toBe("Location");
  });
  it("a location next to a question: only the question is asked", async () => {
    seed({ messages: [unreadable("m2", 3_000, "Location"), student("m1", 6_000, "is there an office near me?")] });
    expect(await run()).toEqual({ done: "answered" });
    expect(ask.mock.calls[0][0].question).toBe("is there an office near me?");
  });
  it("an earlier label is left out of the history", async () => {
    seed({ messages: [student("m3", 3_000, "what is the fee?"), ours("h1", 20 * MIN, "human_agent", "Got it."), unreadable("m1", 25 * MIN, "Contact card")] });
    await run();
    expect(ask.mock.calls[0][0].history).toEqual([{ role: "assistant", content: "Got it." }]);
  });
  it("a real file still gets the file message", async () => {
    seed({ messages: [unreadable("m2", 3_000, "Location"), student("m1", 6_000, null, { attachments: [{ type: "image" }] })] });
    expect(await run()).toEqual({ done: "handed_over", cause: "file" });
    expect(sent()).toEqual(["Thanks for the file. I'm asking a counselor to look at it."]);
  });
});

describe("the link must be on the client's own website", () => {
  const withSources = (...urls: string[]) => judgeServiceReply(stream({ ...good, sources: urls.map((url) => ({ url })) }), SITE, HOST);
  it.each([PAGE, "https://www.admizzeducation.com/answers/x", "https://ADMIZZEDUCATION.COM/x", "https://admizzeducation.com:443/x"])("%s is ours", (url) => {
    expect(withSources(url)).toMatchObject({ ok: true });
  });
  it.each([
    "https://admizz-visa-help.example/pay",
    "https://admizzeducation.com.evil.example/x",
    "https://evil-admizzeducation.com/x",
    "https://pay.admizzeducation.com/x",
    "https://admizzeducation.com:8443/x",
    "https://someone@admizzeducation.com/x",
    "https://admizzeducation.com@evil.example/x",
  ])("%s is not sent", (url) => {
    expect(withSources(url)).toEqual({ ok: false, cause: "unavailable" });
  });
  it("one foreign link among good ones is enough", () => {
    expect(withSources(PAGE, "https://evil.example/")).toEqual({ ok: false, cause: "unavailable" });
  });
  it.each([undefined, "", "https://admizzeducation.com", "admizz", "*.com", 7])("a channel whose website is %s is off", async (siteHost) => {
    seed({ channel: { meta: { accept_required: true, whatsapp_ai: { mode: "test", siteId: SITE, siteHost, testNumbers: [PHONE] } } } });
    await silent();
  });
  it.each(["", "https://admizzeducation.com/answers", "admizz"])("the settings refuse '%s'", (siteHost) => {
    expect(parseWhatsappAiSettings({ mode: "test", siteId: SITE, siteHost, testNumbers: [PHONE] })).toMatchObject({ ok: false, errors: { siteHost: expect.any(Array) } });
  });
  it("the website changed while the answer was on its way: nothing is sent", async () => {
    const f = seed();
    ask.mockImplementation(async () => {
      f.tables.inbox_channels[0].meta = { accept_required: true, whatsapp_ai: { mode: "test", siteId: SITE, siteHost: "another-client.com", testNumbers: [PHONE] } };
      return KB;
    });
    expect(await run()).toEqual({ done: "nothing" });
    expect(adapterSend).not.toHaveBeenCalled();
  });
});

// ── EDGEX-292 G3 and G4 ──────────────────────────────────────────────────────────────────────────────────────────────

describe("G3: the AI says what it is again after a day of silence from it", () => {
  const earlier = (msAgo: number) => [student("m2", 5_000), ours("a1", msAgo, "ai_agent", "earlier answer", { ai_metadata: { source: "whatsapp_ai", reply_to: "m0" } }), student("m0", msAgo + MIN)];
  it("23 hours after the last AI answer: no line", async () => {
    seed({ messages: earlier(23 * HOUR) });
    await run();
    expect(sent()).toEqual([`${ANSWER}\n${PAGE}`]);
  });
  it("25 hours after the last AI answer: the line again", async () => {
    seed({ messages: earlier(25 * HOUR) });
    await run();
    expect(sent()).toEqual([`${ANSWER}\n${PAGE}\n${FIRST_REPLY_LINE}`]);
  });
  it("an answer that failed to send doesn't count as having said it", async () => {
    seed({ messages: [student("m2", 5_000), ours("a1", 40 * MIN, "ai_agent", "x", { status: "failed", provider_message_id: null, ai_metadata: { source: "whatsapp_ai", reply_to: "m0" } }), student("m0", 41 * MIN)] });
    await run();
    expect(sent()[0]).toContain(FIRST_REPLY_LINE);
  });
});

describe("G4: each source link of a two-country answer, at most two", () => {
  const OTHER = "https://admizzeducation.com/answers/canada-pal-requirement-nepali-students";
  const THIRD = "https://admizzeducation.com/study-in-germany";
  const answer = (urls: string[]): ServiceVerdict => ({ ok: true, basis: "kb", answer: ANSWER, sources: urls.map((url) => ({ title: "Page", url })) });
  it("two pages: both links", async () => {
    seed();
    ask.mockResolvedValue(answer([PAGE, OTHER]));
    await run();
    expect(sent()).toEqual([`${ANSWER}\n${PAGE}\n${OTHER}\n${FIRST_REPLY_LINE}`]);
  });
  it("three pages: two links; the same page twice: one", async () => {
    seed();
    ask.mockResolvedValue(answer([PAGE, OTHER, THIRD]));
    await run();
    expect(sent()[0]).toContain(OTHER);
    expect(sent()[0]).not.toContain(THIRD);
    adapterSend.mockClear();
    seed();
    ask.mockResolvedValue(answer([PAGE, PAGE]));
    await run();
    expect(sent()).toEqual([`${ANSWER}\n${PAGE}\n${FIRST_REPLY_LINE}`]);
  });
});

describe("from the webhook to the reply, with the real timer", () => {
  it("three quick messages get one answer, and the same WhatsApp event twice gets one answer", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const ev = (id: string, wamid: string, text: string) => ({
        id, tenant_id: T, type: "inbox.inbound_received", status: "pending", attempts: 0,
        payload: { channel_id: "ch1", tenant_id: T, provider: "whatsapp", external_contact_id: PHONE, contact_phone: `+${PHONE}`, provider_message_id: wamid, provider_timestamp: new Date().toISOString(), content_text: text, attachments: [] },
      });
      const f = seed({ messages: [], extra: { events: [ev("e1", "w1", "what is the fee"), ev("e2", "w2", "in the UK"), ev("e3", "w3", "for masters"), ev("e4", "w3", "for masters")] } });
      const fetchSpy = vi.fn(async () => new Response(stream(good)));
      vi.stubGlobal("fetch", fetchSpy);
      for (const id of ["e1", "e2", "e3", "e4"]) {
        await processInboundEventsByIds([id]);
        await new Promise((r) => setImmediate(r));
      }
      await vi.advanceTimersByTimeAsync(2_500);
      for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
      expect(fetchSpy).toHaveBeenCalledTimes(1);
      expect(f.tables.messages.filter((m) => m.author_type === "ai_agent")).toHaveLength(1);
      expect(adapterSend).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

// ── 8. give back ─────────────────────────────────────────────────────────────────────────────────────────────────────

describe("Give back to AI", () => {
  const as = (userId: string, role = "staff") => {
    state.auth = { userId, tenantId: T, role, branchId: null, permissions: resolvePermissions(role as never, null) };
  };
  const p = () => ({ params: Promise.resolve({ id: "c1" }) });
  const post = () => giveBack({} as never, p());
  const offered = async () => (await (await giveBackAllowed({} as never, p())).json()).data.allowed as boolean;
  const owned = { ai_autonomy: "off", assignee_type: "human", assigned_to_user_id: U1 };

  it("the owner can: owner gone, AI on, the request cleared, a note and an audit line", async () => {
    as(U1);
    const f = seed({ chat: { ...owned, meta: { wa_bsuid: "NP.1", needs_human: { at: ago(MIN) }, wa_request: { at: ago(MIN), state: "accepted" }, callback_task_id: "task-1" } } });
    expect(await offered()).toBe(true);
    expect((await post()).status).toBe(200);
    expect(chat(f)).toMatchObject({ assignee_type: "unassigned", assigned_to_user_id: null, ai_autonomy: "autonomous" });
    expect(chat(f).meta).toEqual({ wa_bsuid: "NP.1", wa_ai_since: expect.any(String) });
    expect(f.tables.messages.at(-1)).toMatchObject({ author_type: "system", content_text: "Nisha gave this chat back to the AI" });
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ action: "inbox.whatsapp_ai_give_back", userId: U1 }));
  });
  it("an admin can, on someone else's chat", async () => {
    as(ADMIN, "admin");
    const f = seed({ chat: owned });
    expect((await post()).status).toBe(200);
    expect(chat(f).ai_autonomy).toBe("autonomous");
  });
  it("another counselor can't, and can't even see the chat", async () => {
    as(U2);
    const f = seed({ chat: owned });
    expect(await offered()).toBe(false);
    expect((await post()).status).toBe(404);
    expect(chat(f)).toMatchObject(owned);
  });
  it("someone who can read every chat but isn't the owner or an admin can't", async () => {
    as(U2);
    (state.auth as { permissions: { leadScope: string } }).permissions.leadScope = "all";
    const f = seed({ chat: owned });
    expect((await post()).status).toBe(403);
    expect(chat(f)).toMatchObject(owned);
  });
  it.each([
    ["after STOP", { chat: owned, stopped: true }, /typed STOP/],
    ["on a closed chat", { chat: { ...owned, status: "closed" } }, /closed/],
    ["when the switches don't cover the chat", { chat: { ...owned, external_contact_id: "9779800000002", contact_phone: null } }, /aren't switched on for this chat/],
    ["when the company's AI is off", { chat: owned, tenant: { ai_enabled: false } }, /aren't switched on/],
  ])("refused %s, with a clear message", async (_name, o, message) => {
    as(ADMIN, "admin");
    const f = seed(o as never);
    expect(await offered()).toBe(false);
    const res = await post();
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toMatch(message);
    expect(chat(f).ai_autonomy).toBe("off");
  });
  it("two people at the same moment: one of them does it", async () => {
    as(ADMIN, "admin");
    const f = seed({ chat: owned });
    const results = await Promise.all([post(), post()]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(f.tables.messages.filter((m) => String(m.content_text).includes("gave this chat back"))).toHaveLength(1);
  });
  it("the owner changed between the read and the write: nothing happens", async () => {
    as(U1);
    const f = seed({ chat: owned });
    hook = (call) => {
      if (call.table === "conversations" && call.op === "update") {
        hook = null;
        f.tables.conversations[0].assigned_to_user_id = U2;
      }
    };
    expect((await post()).status).toBe(409);
    expect(chat(f)).toMatchObject({ assigned_to_user_id: U2, ai_autonomy: "off" });
  });
  it("old messages aren't answered: the AI waits for the student's next one", async () => {
    as(U1);
    const f = seed({ chat: owned, messages: [student("m1", 3 * MIN)] });
    expect((await post()).status).toBe(200);
    await silent();
    expect(await sweepWhatsappAi(Date.now() + MIN, state.db as never, vi.fn(), () => false)).toEqual({ restarted: 0, handedOver: 0 });
    f.tables.messages.unshift(student("m2", -1_000, "and for Canada?"));
    expect(await run()).toEqual({ done: "answered" });
    expect(ask.mock.calls[0][0].question).toBe("and for Canada?");
  });
});

// ── 9. after a restart ───────────────────────────────────────────────────────────────────────────────────────────────

describe("after a restart", () => {
  const schedule = vi.fn();
  const sweep = () => sweepWhatsappAi(Date.now(), state.db as never, schedule, () => false);
  const waitingFor = (ms: number) => seed({ chat: { last_message_at: ago(ms) }, messages: [student("m1", ms)] });

  it("10 seconds: left alone, it may still be on its way", async () => {
    waitingFor(10_000);
    expect(await sweep()).toEqual({ restarted: 0, handedOver: 0 });
  });
  it("1 minute: the reply is started again", async () => {
    waitingFor(MIN);
    expect(await sweep()).toEqual({ restarted: 1, handedOver: 0 });
    expect(schedule).toHaveBeenCalledWith(T, "c1");
  });
  it("31 minutes: handed over", async () => {
    const f = waitingFor(31 * MIN);
    expect(await sweep()).toEqual({ restarted: 0, handedOver: 1 });
    expect(chat(f).meta).toMatchObject({ needs_human: { detail: "unavailable" } });
    expect(state.order).toEqual(["alert", "alert", "message"]);
  });
  it("25 hours: nothing", async () => {
    waitingFor(25 * HOUR);
    expect(await sweep()).toEqual({ restarted: 0, handedOver: 0 });
    expect(adapterSend).not.toHaveBeenCalled();
  });
  it("three tries for one message, then handed over", async () => {
    waitingFor(MIN);
    for (let i = 0; i < 3; i++) expect(await sweep()).toEqual({ restarted: 1, handedOver: 0 });
    expect(await sweep()).toEqual({ restarted: 0, handedOver: 1 });
    expect(schedule).toHaveBeenCalledTimes(3);
  });
  it("a chat already answered is left alone", async () => {
    seed({ messages: [ours("a1", 30_000, "ai_agent", "done", { ai_metadata: { source: "whatsapp_ai", reply_to: "m1" } }), student("m1", 2 * MIN)] });
    expect(await sweep()).toEqual({ restarted: 0, handedOver: 0 });
  });
  it("a chat whose timer is still pending is left to it", async () => {
    waitingFor(MIN);
    expect(await sweepWhatsappAi(Date.now(), state.db as never, schedule, () => true)).toEqual({ restarted: 0, handedOver: 0 });
  });
  it.each([
    ["the AI is off", { chat: { ai_autonomy: "off" } }],
    ["someone owns it", { chat: { assignee_type: "human", assigned_to_user_id: U1 } }],
    ["STOP is set", { stopped: true }],
    ["the number is no longer listed", { chat: { external_contact_id: "9779800000002", contact_phone: null } }],
  ])("nothing when %s, however long it has been", async (_name, o) => {
    seed({ messages: [student("m1", 45 * MIN)], ...(o as object) });
    expect(await sweep()).toEqual({ restarted: 0, handedOver: 0 });
    expect(adapterSend).not.toHaveBeenCalled();
  });
  it("nothing at all with the server switch off", async () => {
    waitingFor(31 * MIN);
    vi.stubEnv("INBOX_WHATSAPP_AI_ENABLED", "");
    expect(await sweep()).toEqual({ restarted: 0, handedOver: 0 });
  });
});

// ── 10. other companies, and who sees the numbers ────────────────────────────────────────────────────────────────────

describe("another company", () => {
  const theirs = {
    conversations: [{ id: "c2", tenant_id: "t2", channel_id: "ch2", provider: "whatsapp", external_contact_id: PHONE, status: "open", assignee_type: "unassigned", assigned_to_user_id: null, ai_autonomy: "autonomous", meta: {}, last_message_at: ago(MIN) }],
    inbox_channels: [{ id: "ch2", tenant_id: "t2", provider: "whatsapp", status: "active", meta: { accept_required: true } }],
    tenants: [{ id: "t2", ai_enabled: true, industry_id: "education_consultancy" }],
    messages: [{ ...student("x1", MIN), tenant_id: "t2", conversation_id: "c2", channel_id: "ch2" }],
  };
  it("its chats are not answered through ours, and ours not through its id", async () => {
    seed({ extra: theirs });
    expect(await runWhatsappAiReply({ tenantId: T, conversationId: "c2" }, deps())).toEqual({ done: "nothing" });
    expect(await runWhatsappAiReply({ tenantId: "t2", conversationId: "c1" }, deps())).toEqual({ done: "nothing" });
    expect(ask).not.toHaveBeenCalled();
  });
  it("our channel's switches don't cover its chats, even with the same test number", async () => {
    const f = seed({ extra: theirs });
    await sweepWhatsappAi(Date.now() + HOUR, state.db as never, vi.fn(), () => false);
    expect(f.tables.conversations.find((c) => c.id === "c2")).toMatchObject({ ai_autonomy: "autonomous", meta: {} });
    expect(f.tables.messages.filter((m) => m.tenant_id === "t2")).toHaveLength(1);
  });
  it("switching our AI off doesn't touch its chats", async () => {
    state.auth = { userId: ADMIN, tenantId: T, role: "admin", branchId: null, permissions: resolvePermissions("admin", null) };
    const f = seed({ extra: { ...theirs, conversations: [{ ...theirs.conversations[0], channel_id: "ch1" }] } });
    const res = await patchChannel(new Request("http://t/x", { method: "PATCH", body: JSON.stringify({ whatsapp_ai: { mode: "off" } }) }) as never, { params: Promise.resolve({ id: "ch1" }) });
    expect(res.status).toBe(200);
    expect(chat(f).ai_autonomy).toBe("off");
    expect(f.tables.conversations[1].ai_autonomy).toBe("autonomous");
  });
});

describe("the settings", () => {
  const as = (role: string, tenantId = T) => {
    state.auth = { userId: U1, tenantId, role, branchId: null, permissions: resolvePermissions(role as never, null) };
  };
  const set = (body: unknown) => patchChannel(new Request("http://t/x", { method: "PATCH", body: JSON.stringify(body) }) as never, { params: Promise.resolve({ id: "ch1" }) });
  const errorOf = async (res: Response) => JSON.stringify((await res.json()).error);

  it("an admin turns it on; numbers are stored as digits and the channel's other settings are kept", async () => {
    as("admin");
    const f = seed({ channel: { meta: { accept_required: true, waba_id: "123" } } });
    expect((await set({ whatsapp_ai: { mode: "test", siteId: SITE, siteHost: HOST, testNumbers: ["+977 980-0000001", "+977 9800000001", "+91 98000 00001"] } })).status).toBe(200);
    expect(f.tables.inbox_channels[0].meta).toEqual({ accept_required: true, waba_id: "123", whatsapp_ai: { mode: "test", siteId: SITE, siteHost: HOST, testNumbers: [PHONE, "919800000001"] } });
  });
  it.each([
    ["no site id", { mode: "test", siteId: "", testNumbers: [PHONE] }],
    ["no numbers", { mode: "test", siteId: SITE, siteHost: HOST, testNumbers: [] }],
    ["a number with no country code and a leading 0", { mode: "test", siteId: SITE, siteHost: HOST, testNumbers: ["09800000001"] }],
    ["letters", { mode: "test", siteId: SITE, siteHost: HOST, testNumbers: ["everyone"] }],
    ["21 numbers", { mode: "test", siteId: SITE, siteHost: HOST, testNumbers: Array.from({ length: 21 }, (_, i) => `97798000000${String(i).padStart(2, "0")}`) }],
    ["a mode that doesn't exist", { mode: "everyone", siteId: SITE, siteHost: HOST, testNumbers: [PHONE] }],
  ])("refused: %s", async (_name, value) => {
    as("admin");
    const f = seed({ channel: { meta: { accept_required: true } } });
    expect((await set({ whatsapp_ai: value })).status).toBe(422);
    expect(f.tables.inbox_channels[0].meta).toEqual({ accept_required: true });
  });
  it("test mode needs 'must accept' on", async () => {
    as("admin");
    const f = seed({ channel: { meta: {} } });
    const res = await set({ whatsapp_ai: { mode: "test", siteId: SITE, siteHost: HOST, testNumbers: [PHONE] } });
    expect(res.status).toBe(422);
    expect(await errorOf(res)).toMatch(/Turn on .*Counselors must accept a chat before replying.* first/);
    expect(f.tables.inbox_channels[0].meta).toEqual({});
  });
  it("'must accept' can't be turned off while the AI is on", async () => {
    as("admin");
    const f = seed();
    const res = await set({ accept_required: false });
    expect(res.status).toBe(422);
    expect(await errorOf(res)).toMatch(/Turn off AI replies on WhatsApp first/);
    expect((f.tables.inbox_channels[0].meta as Row).accept_required).toBe(true);
  });
  it("switching the AI off takes it out of this number's chats", async () => {
    as("admin");
    const f = seed();
    expect((await set({ whatsapp_ai: { mode: "off" } })).status).toBe(200);
    expect(chat(f).ai_autonomy).toBe("off");
  });
  it("staff can't change it", async () => {
    as("staff");
    seed();
    expect((await set({ whatsapp_ai: { mode: "off" } })).status).toBe(403);
  });
  it("another company's channel is not found", async () => {
    as("admin", "t2");
    const f = seed();
    expect((await set({ whatsapp_ai: { mode: "off" } })).status).toBe(404);
    expect((f.tables.inbox_channels[0].meta as Row).whatsapp_ai).toMatchObject({ mode: "test" });
  });
  it.each(["owner", "admin"])("the channel list gives the numbers to an %s", async (role) => {
    as(role);
    seed();
    const body = await (await listChannels()).json();
    expect(body.data[0].whatsapp_ai).toEqual({ mode: "test", siteId: SITE, siteHost: HOST, testNumbers: [PHONE] });
  });
  it.each(["staff", "viewer"])("the channel list never gives the numbers to a %s", async (role) => {
    as(role);
    seed();
    const text = JSON.stringify(await (await listChannels()).json());
    expect(text).not.toContain(PHONE);
    expect(text).not.toContain("whatsapp_ai");
  });
});

// ── 11. logs ─────────────────────────────────────────────────────────────────────────────────────────────────────────

describe("nothing the student or the AI wrote is logged", () => {
  const Q = "zebra-question about my visa";
  const A = "penguin-answer from the website";
  const messages = () => [student("m1", 5_000, Q), ours("h1", 30 * MIN, "human_agent", "otter-history")];
  const clean = () => {
    const logged = JSON.stringify(state.logs);
    for (const secret of ["zebra-question", "penguin-answer", "otter-history"]) expect(logged).not.toContain(secret);
    expect(JSON.stringify(audit.mock.calls)).not.toMatch(/zebra-question|penguin-answer|otter-history/);
  };
  it("on an answer", async () => {
    seed({ messages: messages() });
    ask.mockResolvedValue({ ...KB, answer: A });
    expect(await run()).toEqual({ done: "answered" });
    clean();
  });
  it("on a hand-over", async () => {
    seed({ messages: messages() });
    ask.mockResolvedValue({ ok: false, cause: "out_of_knowledge" });
    await run();
    clean();
  });
  it("when the send throws with the words in its error", async () => {
    seed({ messages: messages() });
    ask.mockResolvedValue({ ...KB, answer: A });
    await run({ send: async () => { throw new Error(`could not send ${A} in reply to ${Q}`); } });
    clean();
  });
  it("on the restart pass", async () => {
    seed({ messages: [student("m1", 31 * MIN, Q)] });
    await sweepWhatsappAi(Date.now(), state.db as never, vi.fn(), () => false);
    clean();
  });
});
