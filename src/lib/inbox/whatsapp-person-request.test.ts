// @vitest-environment node
//
// WhatsApp "can I talk to someone": detection, the alert, the message, the five-minute step, STOP, and the AI staying off.
// Real sendMessage(), real STOP check, in-memory database, a mocked WhatsApp adapter. No network.

import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";
import { resolvePermissions } from "@/lib/api/permissions";

const state = vi.hoisted(() => ({ db: null as unknown, auth: null as unknown, order: [] as string[] }));
const { adapterSend, notify } = vi.hoisted(() => ({ adapterSend: vi.fn(), notify: vi.fn() }));

vi.mock("@/lib/api/auth", () => ({
  authenticateRequest: async () => state.auth,
  requireAdmin: (a: { role: string }) => a.role === "owner" || a.role === "admin",
}));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: async () => state.db, createClient: async () => state.db }));
vi.mock("@/lib/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
  createRequestLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));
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
vi.mock("@/lib/api/audit", () => ({ createAuditLog: vi.fn(), emitEvent: vi.fn() }));

import { isAskForPerson, requestPersonIfAsked, sweepPersonRequests, ASKED_MESSAGE, BUSY_MESSAGE, WAIT_BEFORE_BUSY_MS } from "./whatsapp-person-request";
import { sendMessage } from "./send-message";
import { emitEvent } from "@/lib/api/audit";
import { resolveInboundRecipients } from "./inbound-recipients";
import { processInboundEventsByIds } from "./process-inbound";
import { PATCH as patchChat } from "@/app/(main)/api/v1/inbox/conversations/[id]/route";
import { POST as claim } from "@/app/(main)/api/v1/inbox/conversations/[id]/claim/route";
import { POST as handover } from "@/app/(main)/api/v1/inbox/conversations/[id]/handover/route";
import { PATCH as patchChannel } from "@/app/(main)/api/v1/inbox/channels/[id]/route";

const T = "t1";
const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";
const PHONE = "9779800000001";

// A weekday noon in Nepal: inside the default office hours.
const OPEN_NOW = Date.parse("2026-12-16T06:15:00Z");
const NIGHT = Date.parse("2026-12-16T20:30:00Z");

function seed(o: { switchOn?: boolean; chat?: Record<string, unknown>; stopped?: boolean; events?: Record<string, unknown>[] } = {}) {
  const meta = o.switchOn === false ? {} : { accept_required: true };
  const f = fakeSupabase({
    conversations: [{
      id: "c1", tenant_id: T, channel_id: "ch1", provider: "whatsapp", external_contact_id: PHONE, contact_phone: `+${PHONE}`, contact_display_name: "Sita",
      status: "open", assignee_type: "unassigned", assigned_to_user_id: null, ai_autonomy: "off", lead_id: null, unread_count: 0, meta: {},
      inbox_channels: meta, ...o.chat,
    }],
    inbox_channels: [{ id: "ch1", tenant_id: T, provider: "whatsapp", access_token: "tok", status: "active", meta }],
    messages: [{ id: "in1", tenant_id: T, conversation_id: "c1", direction: "inbound", provider_timestamp: new Date().toISOString(), created_at: new Date().toISOString() }],
    inbox_opt_outs: o.stopped ? [{ id: "o1", tenant_id: T, provider: "whatsapp", contact_key: PHONE, automated_stopped_at: new Date().toISOString(), marketing_stopped_at: new Date().toISOString() }] : [],
    tenant_users: [
      { tenant_id: T, user_id: U1, role: "staff", suspended_at: null, positions: null },
      { tenant_id: T, user_id: U2, role: "staff", suspended_at: null, positions: null },
    ],
    tasks: [],
    events: o.events ?? [],
  });
  state.db = { ...f.db, auth: { admin: { getUserById: async () => ({ data: { user: { user_metadata: { name: "Nisha" } } } }) } } };
  return f;
}
const chat = (f: ReturnType<typeof seed>) => f.tables.conversations[0] as Record<string, unknown> & { meta: Record<string, unknown> };
const ask = (text = "counselor please", now = OPEN_NOW) => requestPersonIfAsked(state.db as never, { tenantId: T, conversationId: "c1", channelId: "ch1", text, now });
const sent = () => adapterSend.mock.calls.map((c) => (c[2] as { text?: string }).text);
const after5 = OPEN_NOW + WAIT_BEFORE_BUSY_MS + 1_000;
const as = (userId: string, role = "staff") => {
  state.auth = { userId, tenantId: T, role, branchId: null, permissions: resolvePermissions(role as never, null) };
};
const p = (id = "c1") => ({ params: Promise.resolve({ id }) });
const req = (body: unknown) => new Request("http://t/x", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) as never;

beforeEach(() => {
  vi.clearAllMocks();
  state.order.length = 0;
  notify.mockImplementation(async () => void state.order.push("alert"));
  adapterSend.mockImplementation(async () => {
    state.order.push("message");
    return { providerMessageId: "wamid.out", sentAt: new Date().toISOString() };
  });
  as(U1);
});

describe("what counts as asking for a person", () => {
  it.each([
    "counselor", "Counsellor", "agent", "human", "counselor please", "Counselor, please!", "please counsellor",
    "can I talk to someone", "Can I talk to someone?", "I want to speak with a counselor", "call me", "Call me please.", "can you call me",
    "connect me with a counselor", "Connect me to an agent",
    "मान्छेसँग कुरा गर्न चाहन्छु", "malai counselor sanga kura garnu cha", "manche sanga kura garna paincha?",
    "talk to a counselor", "talk to counselor", "talk to agent", "speak to a human", "I need a counselor", "need counselor", "real person please",
    "can I speak with your counselor", "can I talk to a counselor about my visa", "hello sir can i talk to counselor", "i want to talk with human",
    "counselor chahiyo", "malai counselor chahiyo", "counselor sanga kura garna milcha?", "manche sanga kura garna milxa",
    "मान्छेसंग कुरा गर्न चाहन्छु", "can you call me tomorrow",
  ])("yes: %s", (t) => expect(isAskForPerson(t)).toBe(true));
  it.each([
    "what is the counselor fee", "human resources course", "travel agent course", "I don't want to talk to a counselor",
    "don't call me", "I already talked to a counselor", "can I become a travel agent",
    "what do they call me", "is there an agent in Pokhara", "hello", "", "   ", null,
  ])("no: %s", (t) => expect(isAskForPerson(t as string | null)).toBe(false));
});

describe("when the student asks", () => {
  it("flags the chat, alerts everyone with the Inbox first, then tells the student", async () => {
    const f = seed();
    expect(await ask()).not.toBeNull();
    expect(chat(f)).toMatchObject({ ai_autonomy: "off", status: "open", meta: { needs_human: { reason: "asked_for_person" }, wa_request: { state: "waiting" } } });
    expect(notify.mock.calls.map((c) => c[0].userId).sort()).toEqual([U1, U2]);
    expect(state.order).toEqual(["alert", "alert", "message"]);
    expect(sent()).toEqual([ASKED_MESSAGE]);
  });
  it("the alert is out before a send that never finishes", async () => {
    seed();
    let release!: (v: unknown) => void;
    adapterSend.mockImplementation(() => new Promise((r) => (release = r)));
    const running = ask();
    await vi.waitFor(() => expect(adapterSend).toHaveBeenCalled());
    expect(notify).toHaveBeenCalledTimes(2);
    release({ providerMessageId: "late", sentAt: new Date().toISOString() });
    await running;
  });
  it("a failed send still leaves the alert and the flag", async () => {
    const f = seed();
    adapterSend.mockRejectedValue(new Error("Meta is down"));
    expect(await ask()).not.toBeNull();
    expect(notify).toHaveBeenCalledTimes(2);
    expect(chat(f).meta.needs_human).toBeDefined();
  });
  it("asking again while waiting does nothing, and the five minutes don't restart", async () => {
    const f = seed();
    await ask();
    notify.mockClear();
    adapterSend.mockClear();
    expect(await ask("call me", OPEN_NOW + 120_000)).toBeNull();
    expect(notify).not.toHaveBeenCalled();
    expect(adapterSend).not.toHaveBeenCalled();
    expect((chat(f).meta.wa_request as { at: string }).at).toBe(new Date(OPEN_NOW).toISOString());
  });
  it("a chat someone owns is left alone", async () => {
    const f = seed({ chat: { assignee_type: "human", assigned_to_user_id: U2 } });
    expect(await ask()).toBeNull();
    expect(chat(f).meta).toEqual({});
  });
  it("switch off: nothing happens", async () => {
    const f = seed({ switchOn: false });
    expect(await ask()).toBeNull();
    expect(chat(f).meta).toEqual({});
    expect(adapterSend).not.toHaveBeenCalled();
  });
  it("a closed chat is opened again, so it can be waiting", async () => {
    const f = seed({ chat: { status: "closed" } });
    expect(await ask()).not.toBeNull();
    expect(chat(f).status).toBe("open");
  });
  describe.each(["closed", "snoozed"])("a %s chat still carrying the flag from a request nobody accepted", (status) => {
    const old = () => {
      const at = new Date(OPEN_NOW - 86_400_000).toISOString();
      return seed({ chat: { status, meta: { needs_human: { at, reason: "asked_for_person" }, wa_request: { at, state: "busy" }, callback_task_id: "yesterdays-task", wa_bsuid: "NP.1" } } });
    };
    it("is a new request: reopened, alerted, answered, new five minutes, new task", async () => {
      const f = old();
      expect(await ask("counselor")).not.toBeNull();
      expect(chat(f)).toMatchObject({ status: "open", meta: { wa_bsuid: "NP.1", needs_human: { at: new Date(OPEN_NOW).toISOString() }, wa_request: { at: new Date(OPEN_NOW).toISOString(), state: "waiting" } } });
      expect(notify).toHaveBeenCalledTimes(2);
      expect(sent()).toEqual([ASKED_MESSAGE]);
      expect(await sweepPersonRequests(OPEN_NOW + WAIT_BEFORE_BUSY_MS - 1_000)).toBe(0);
      expect(await sweepPersonRequests(after5)).toBe(1);
      expect(f.tables.tasks).toHaveLength(1);
      expect(chat(f).meta.callback_task_id).not.toBe("yesterdays-task");
    });
    it("two messages at the same moment still flag it once", async () => {
      old();
      const results = await Promise.all([ask("counselor"), ask("call me")]);
      expect(results.filter(Boolean)).toHaveLength(1);
      expect(notify).toHaveBeenCalledTimes(2);
      expect(sent()).toEqual([ASKED_MESSAGE]);
    });
  });
  it("a closed chat stays closed for an ordinary message", async () => {
    const f = seed({ chat: { status: "closed" } });
    expect(await ask("what is the counselor fee")).toBeNull();
    expect(chat(f).status).toBe("closed");
  });
  it("another company's chat is never touched", async () => {
    const f = seed();
    expect(await requestPersonIfAsked(state.db as never, { tenantId: "t2", conversationId: "c1", channelId: "ch1", text: "agent" })).toBeNull();
    expect(chat(f).meta).toEqual({});
  });
  it("other keys on the chat are kept, and an old call-back task id is dropped", async () => {
    const f = seed({ chat: { meta: { wa_bsuid: "NP.1", callback_task_id: "old-task" } } });
    await ask();
    expect(chat(f).meta.wa_bsuid).toBe("NP.1");
    expect(chat(f).meta.callback_task_id).toBeUndefined();
  });
});

describe("five minutes later", () => {
  it("nothing happens before the five minutes are up", async () => {
    const f = seed();
    await ask();
    expect(await sweepPersonRequests(OPEN_NOW + WAIT_BEFORE_BUSY_MS - 1_000)).toBe(0);
    expect(f.tables.tasks).toHaveLength(0);
  });
  it("tells the student once and creates one WhatsApp call-back task; the AI stays off", async () => {
    const f = seed();
    await ask();
    adapterSend.mockClear();
    expect(await sweepPersonRequests(after5)).toBe(1);
    expect(await sweepPersonRequests(after5 + 60_000)).toBe(0);
    expect(sent()).toEqual([BUSY_MESSAGE]);
    expect(f.tables.tasks).toHaveLength(1);
    expect(f.tables.tasks[0].title).toBe("Call back Sita (WhatsApp)");
    expect(String(f.tables.tasks[0].description)).not.toMatch(/visitor/i);
    expect(chat(f).ai_autonomy).toBe("off");
  });
  it("two sweeps at the same moment still do it once", async () => {
    const f = seed();
    await ask();
    const done = await Promise.all([sweepPersonRequests(after5), sweepPersonRequests(after5)]);
    expect(done[0] + done[1]).toBe(1);
    expect(f.tables.tasks).toHaveLength(1);
  });
  it("outside office hours it says we're closed", async () => {
    seed();
    await ask("agent", NIGHT);
    adapterSend.mockClear();
    await sweepPersonRequests(NIGHT + WAIT_BEFORE_BUSY_MS + 1_000);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatch(/^We're closed now\. A counselor will reply/);
  });
  it("Accept beats it", async () => {
    const f = seed();
    await ask();
    f.tables.conversations[0].inbox_channels = { accept_required: true };
    expect((await claim({} as never, p())).status).toBe(200);
    adapterSend.mockClear();
    expect(await sweepPersonRequests(after5)).toBe(0);
    expect(adapterSend).not.toHaveBeenCalled();
    expect(f.tables.tasks).toHaveLength(0);
    expect(chat(f).meta).toMatchObject({ wa_request: { state: "accepted" } });
  });
  it("an Accept that lands after the step took the request, before its send: task, but no 'busy' message", async () => {
    const f = seed();
    await ask();
    adapterSend.mockClear();
    vi.mocked(emitEvent).mockImplementationOnce((async () => {
      Object.assign(f.tables.conversations[0], { assignee_type: "human", assigned_to_user_id: U2 });
    }) as never);
    expect(await sweepPersonRequests(after5)).toBe(1);
    expect(f.tables.tasks).toHaveLength(1);
    expect(adapterSend).not.toHaveBeenCalled();
  });
  it("switch turned off in the meantime: nothing", async () => {
    const f = seed();
    await ask();
    f.tables.inbox_channels[0].meta = {};
    expect(await sweepPersonRequests(after5)).toBe(0);
    expect(f.tables.tasks).toHaveLength(0);
  });
  it("a later request gets its own task", async () => {
    const f = seed();
    await ask();
    await sweepPersonRequests(after5);
    const first = chat(f).meta.callback_task_id;
    expect(first).toBeTruthy();
    const rest = { ...chat(f).meta };
    delete rest.needs_human;
    f.tables.conversations[0].meta = rest;
    const later = OPEN_NOW + 30 * 60_000;
    expect(await ask("agent", later)).not.toBeNull();
    expect(await sweepPersonRequests(later + WAIT_BEFORE_BUSY_MS + 1_000)).toBe(1);
    expect(f.tables.tasks).toHaveLength(2);
    expect(chat(f).meta.callback_task_id).not.toBe(first);
  });
});

describe("after STOP", () => {
  it("no automatic message at either step, but the alert and the task still happen", async () => {
    const f = seed({ stopped: true });
    expect(await ask()).not.toBeNull();
    expect(notify).toHaveBeenCalledTimes(2);
    expect(await sweepPersonRequests(after5)).toBe(1);
    expect(f.tables.tasks).toHaveLength(1);
    expect(adapterSend).not.toHaveBeenCalled();
  });
});

describe("through the real inbound path", () => {
  const event = (text: string) => ({
    id: "e1", tenant_id: T, type: "inbox.inbound_received", status: "pending", attempts: 0,
    payload: { channel_id: "ch1", tenant_id: T, provider: "whatsapp", external_contact_id: PHONE, contact_phone: `+${PHONE}`, contact_bsuid: "NP.123", provider_message_id: "wamid.1", provider_timestamp: new Date().toISOString(), content_text: text, attachments: [] },
  });
  it("a WhatsApp message asking for a counselor leaves the chat waiting, and the later chat update doesn't undo it", async () => {
    const f = seed({ events: [event("can I talk to someone")] });
    expect(await processInboundEventsByIds(["e1"])).toMatchObject({ processed: 1 });
    expect(chat(f).meta).toMatchObject({ wa_bsuid: "NP.123", needs_human: { reason: "asked_for_person" }, wa_request: { state: "waiting" } });
    expect(sent()).toEqual([ASKED_MESSAGE]);
  });
  it("an ordinary message doesn't", async () => {
    const f = seed({ events: [event("what is the counselor fee")] });
    expect(await processInboundEventsByIds(["e1"])).toMatchObject({ processed: 1 });
    expect(chat(f).meta.needs_human).toBeUndefined();
    expect(adapterSend).not.toHaveBeenCalled();
  });
});

describe("who gets the bell", () => {
  const ask2 = (over: Record<string, unknown>) =>
    resolveInboundRecipients(state.db as never, { tenantId: T, provider: "whatsapp", assigneeType: "unassigned", assignedToUserId: null, leadId: null, channelId: "ch1", status: "open", meta: {}, ...over });
  const waiting = { meta: { needs_human: { at: "2026-12-16T06:00:00Z", reason: "asked_for_person" } } };
  it("waiting: everyone with the Inbox", async () => {
    seed();
    expect((await ask2(waiting)).userIds.sort()).toEqual([U1, U2]);
  });
  it("accepted: only the owner", async () => {
    seed();
    expect((await ask2({ assigneeType: "human", assignedToUserId: U2 })).userIds).toEqual([U2]);
  });
  it("unowned and not waiting: as before (admins when there is no lead)", async () => {
    seed();
    expect((await ask2({})).userIds).toEqual(["admin-1"]);
  });
  it("closed or switch off: as before", async () => {
    seed();
    expect((await ask2({ ...waiting, status: "closed" })).userIds).toEqual(["admin-1"]);
    seed({ switchOn: false });
    expect((await ask2(waiting)).userIds).toEqual(["admin-1"]);
  });
});

describe.each([true, false])("the AI goes off and stays off (switch %s)", (switchOn) => {
  const ai = { ai_autonomy: "suggest" };
  if (switchOn) {
    it("Accept", async () => {
      const f = seed({ chat: { ...ai, meta: { needs_human: { at: "2026-12-16T06:00:00Z" } } } });
      expect((await claim({} as never, p())).status).toBe(200);
      expect(chat(f).ai_autonomy).toBe("off");
    });
    it("Hand over", async () => {
      const f = seed({ chat: { ...ai, assignee_type: "human", assigned_to_user_id: U1 } });
      expect((await handover(req({ to_user_id: U2 }), p())).status).toBe(200);
      expect(chat(f)).toMatchObject({ assigned_to_user_id: U2, ai_autonomy: "off" });
    });
  } else {
    it("a new assignee", async () => {
      as(U1, "admin");
      const f = seed({ switchOn, chat: ai });
      expect((await patchChat(req({ assigned_to_user_id: U2, assignee_type: "human" }), p())).status).toBe(200);
      expect(chat(f).ai_autonomy).toBe("off");
      expect((await patchChat(req({ assigned_to_user_id: null, assignee_type: "unassigned" }), p())).status).toBe(200);
      expect(chat(f).ai_autonomy).toBe("off");
    });
  }
  it("a manual reply", async () => {
    const f = seed({ switchOn, chat: ai });
    expect((await sendMessage({ tenantId: T, conversationId: "c1", content: "hi", author: { type: "human_agent", userId: U1 } })).status).toBe("sent");
    expect(chat(f).ai_autonomy).toBe("off");
  });
  it.each(["suggest", "autonomous"])("turning it to %s is refused, even for an admin", async (value) => {
    as(U1, "admin");
    const f = seed({ switchOn });
    const res = await patchChat(req({ ai_autonomy: value }), p());
    expect(res.status).toBe(409);
    expect(chat(f).ai_autonomy).toBe("off");
  });
  it("someone who is neither the owner nor an admin can't change it at all", async () => {
    // an unrestricted non-admin, so it is the AI rule that refuses and not visibility
    as(U1);
    (state.auth as { permissions: { leadScope: string } }).permissions.leadScope = "all";
    seed({ switchOn, chat: { assignee_type: "human", assigned_to_user_id: U2 } });
    expect((await patchChat(req({ ai_autonomy: "off" }), p())).status).toBe(403);
  });
});

describe("the switch itself", () => {
  const set = (body: unknown) => patchChannel(req(body), p("ch1"));
  it("an admin turns it on and the channel's other settings are kept", async () => {
    as(U1, "admin");
    const f = seed({ switchOn: false });
    f.tables.inbox_channels[0].meta = { waba_id: "123", health: { ok: true } };
    expect((await set({ accept_required: true })).status).toBe(200);
    expect(f.tables.inbox_channels[0].meta).toEqual({ waba_id: "123", health: { ok: true }, accept_required: true });
  });
  it("staff can't", async () => {
    seed({ switchOn: false });
    expect((await set({ accept_required: true })).status).toBe(403);
  });
  it("another company's channel is not found", async () => {
    as(U1, "admin");
    (state.auth as { tenantId: string }).tenantId = "t2";
    const f = seed({ switchOn: false });
    expect((await set({ accept_required: true })).status).toBe(404);
    expect(f.tables.inbox_channels[0].meta).toEqual({});
  });
  it("only WhatsApp channels have it, and it must be true or false", async () => {
    as(U1, "admin");
    const f = seed({ switchOn: false });
    expect((await set({ accept_required: "yes" })).status).toBe(422);
    f.tables.inbox_channels[0].provider = "messenger";
    expect((await set({ accept_required: true })).status).toBe(422);
  });
});
