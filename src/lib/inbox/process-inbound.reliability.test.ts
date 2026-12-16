// EDGEX-274 (Build 1): an inbound message is never lost, never handled twice, and an interrupted run is finished. STOP/START end to end.
// Mocked database, no local DB needed.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";

const { createServiceClient, sendMessage, dispatchVisitorTurn, upsertThreadNotification, resolveAndStoreAttachments } = vi.hoisted(() => ({
  createServiceClient: vi.fn(),
  sendMessage: vi.fn(),
  dispatchVisitorTurn: vi.fn(),
  upsertThreadNotification: vi.fn(),
  resolveAndStoreAttachments: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient }));
vi.mock("./send-message", () => ({ sendMessage }));
vi.mock("./media", () => ({ resolveAndStoreAttachments }));
vi.mock("./crypto", () => ({ decryptToken: (t: string) => t }));
vi.mock("@/lib/inbox/ai-reply/dispatch", () => ({ dispatchVisitorTurn }));
vi.mock("@/lib/inbox/inbound-recipients", () => ({ resolveInboundRecipients: async () => ({ userIds: ["u1"], title: "New message" }) }));
vi.mock("@/lib/notifications", () => ({ NotificationTypes: { INBOX_MESSAGE_RECEIVED: "x" }, upsertThreadNotification }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { processInboundEventsByIds } from "./process-inbound";
import { START_CONFIRMATION, STOP_CONFIRMATION, STOP_NOTE } from "./opt-out";

const PHONE = "9779800000001";
const AT = "2026-12-16T10:00:00.000Z";
const LATER = "2026-12-16T10:05:00.000Z";
const event = (id: string, over: Record<string, unknown> = {}) => ({
  id, tenant_id: "t1", type: "inbox.inbound_received", status: "pending", attempts: 0,
  payload: {
    channel_id: "ch1", tenant_id: "t1", provider: "whatsapp", external_contact_id: PHONE, contact_phone: `+${PHONE}`, contact_display_name: "Sita",
    provider_message_id: "wamid.1", provider_timestamp: AT, content_text: "hello", attachments: [], ...over,
  },
});

function setup(events: Record<string, unknown>[], extra: Record<string, Record<string, unknown>[]> = {}, fail?: (c: FakeCall) => string | null | undefined) {
  const fake = fakeSupabase({ events, conversations: [], messages: [], leads: [], inbox_channels: [{ id: "ch1", access_token: "tok" }], ...extra }, {
    unique: { messages: ["channel_id", "provider_message_id"] },
    fail,
  });
  createServiceClient.mockResolvedValue(fake.db);
  return fake;
}
const inbound = (f: ReturnType<typeof setup>) => f.tables.messages.filter((m) => m.direction === "inbound");

beforeEach(() => {
  vi.clearAllMocks();
  sendMessage.mockResolvedValue({ status: "sent" });
  resolveAndStoreAttachments.mockResolvedValue([{ type: "image", path: "p" }]);
});

describe("inbound reliability", () => {
  it("a message is saved, counted, announced once, and marked finished", async () => {
    const f = setup([event("e1")]);
    expect(await processInboundEventsByIds(["e1"])).toEqual({ processed: 1, skipped: 0, errors: 0 });
    expect(inbound(f)).toHaveLength(1);
    expect(inbound(f)[0]).toMatchObject({ content_text: "hello", inbound_processing_at: null });
    expect(f.tables.conversations[0]).toMatchObject({ unread_count: 1 });
    expect(f.tables.events[0].status).toBe("completed");
    expect(upsertThreadNotification).toHaveBeenCalledTimes(1);
  });

  it("Meta sends the same message again → no second message, count, alert or reply", async () => {
    const f = setup([event("e1"), event("e2")]);
    await processInboundEventsByIds(["e1"]);
    await processInboundEventsByIds(["e2"]);
    expect(inbound(f)).toHaveLength(1);
    expect(f.tables.conversations[0].unread_count).toBe(1);
    expect(upsertThreadNotification).toHaveBeenCalledTimes(1);
    expect(dispatchVisitorTurn).toHaveBeenCalledTimes(1);
    expect(f.tables.events.map((e) => e.status)).toEqual(["completed", "completed"]);
  });

  it("a message from before the migration (no marker) counts as finished", async () => {
    const f = setup([event("e1")], {
      conversations: [{ id: "c1", tenant_id: "t1", channel_id: "ch1", external_contact_id: PHONE, unread_count: 0 }],
      messages: [{ id: "m1", tenant_id: "t1", channel_id: "ch1", conversation_id: "c1", provider_message_id: "wamid.1", direction: "inbound" }],
    });
    await processInboundEventsByIds(["e1"]);
    expect(f.tables.events[0].status).toBe("completed");
    expect(upsertThreadNotification).not.toHaveBeenCalled();
  });

  const halfDone = (processingAt: string, conv: Record<string, unknown> = {}, msg: Record<string, unknown> = {}) => ({
    conversations: [{ id: "c1", tenant_id: "t1", channel_id: "ch1", external_contact_id: PHONE, contact_phone: `+${PHONE}`, unread_count: 0, last_message_at: AT, ...conv }],
    messages: [{ id: "m1", tenant_id: "t1", channel_id: "ch1", conversation_id: "c1", provider_message_id: "wamid.1", direction: "inbound", attachments: [], inbound_processing_at: processingAt, ...msg }],
  });
  const longAgo = () => new Date(Date.now() - 10 * 60_000).toISOString();

  it("the server died right after saving the message → the next pass finishes it, once", async () => {
    const f = setup([event("e1")], halfDone(longAgo()));
    await processInboundEventsByIds(["e1"]);
    expect(inbound(f)).toHaveLength(1);
    expect(f.tables.conversations[0].unread_count).toBe(1);
    expect(upsertThreadNotification).toHaveBeenCalledTimes(1);
    expect(inbound(f)[0].inbound_processing_at).toBeNull();
    expect(f.tables.events[0].status).toBe("completed");
  });

  it("finishing does not count a message twice, or drag the chat back behind a newer one", async () => {
    const f = setup([event("e1")], halfDone(longAgo(), { unread_count: 1 }));
    await processInboundEventsByIds(["e1"]);
    expect(f.tables.conversations[0].unread_count).toBe(1);

    const g = setup([event("e1")], halfDone(longAgo(), { unread_count: 0, last_message_at: LATER }));
    await processInboundEventsByIds(["e1"]);
    expect(g.tables.conversations[0]).toMatchObject({ unread_count: 0, last_message_at: LATER });
  });

  it("finishing fetches a photo that was never stored, and never fetches a stored one again", async () => {
    const photo = { content_text: null, attachments: [{ type: "image", providerMediaId: "x", mimeType: null, filename: null }] };
    const f = setup([event("e1", photo)], halfDone(longAgo()));
    await processInboundEventsByIds(["e1"]);
    expect(inbound(f)[0].attachments).toEqual([{ type: "image", path: "p" }]);

    resolveAndStoreAttachments.mockClear();
    setup([event("e1", photo)], halfDone(longAgo(), {}, { attachments: [{ type: "image", path: "old" }] }));
    await processInboundEventsByIds(["e1"]);
    expect(resolveAndStoreAttachments).not.toHaveBeenCalled();
  });

  it("another run is on the message right now → hands off, keeps the event, uses no try", async () => {
    const f = setup([event("e1")], halfDone(new Date().toISOString()));
    expect(await processInboundEventsByIds(["e1"])).toEqual({ processed: 0, skipped: 1, errors: 0 });
    expect(f.tables.events[0]).toMatchObject({ status: "pending", attempts: 0 });
    expect(upsertThreadNotification).not.toHaveBeenCalled();
  });

  it("a duplicate that fails never releases the message of the run that owns it", async () => {
    const held = new Date().toISOString();
    const f = setup([event("e1")], halfDone(held), (c) => (c.table === "messages" && c.op === "select" ? "db down" : null));
    await processInboundEventsByIds(["e1"]);
    expect(f.tables.messages[0].inbound_processing_at).toBe(held);
  });

  it("the database fails halfway → the event stays, and the next try finishes the same message", async () => {
    let down = true;
    const f = setup([event("e1")], {}, (c) => (down && c.table === "conversations" && c.op === "update" ? "db down" : null));
    expect((await processInboundEventsByIds(["e1"])).errors).toBe(1);
    expect(f.tables.events[0]).toMatchObject({ status: "pending", attempts: 1 });
    down = false;
    await processInboundEventsByIds(["e1"]);
    expect(inbound(f)).toHaveLength(1);
    expect(f.tables.conversations[0].unread_count).toBe(1);
    expect(f.tables.events[0].status).toBe("completed");
  });

  it("a long outage doesn't lose the message: it is given up only after 10 tries AND a day", async () => {
    let down = true;
    const f = setup([{ ...event("e1"), created_at: new Date().toISOString() }], {}, (c) => (down && c.table === "messages" && c.op === "insert" ? "db down" : null));
    for (let i = 0; i < 30; i++) await processInboundEventsByIds(["e1"]);
    expect(f.tables.events[0]).toMatchObject({ status: "pending", attempts: 30 });
    down = false;
    await processInboundEventsByIds(["e1"]);
    expect(f.tables.events[0].status).toBe("completed");
    expect(inbound(f)).toHaveLength(1);
  });

  it("a day-old event that still fails, and a broken one, are given up", async () => {
    const dayOld = { ...event("e1"), attempts: 9, created_at: new Date(Date.now() - 25 * 3_600_000).toISOString() };
    const broken = { ...event("e2", { external_contact_id: null }), attempts: 9, created_at: new Date().toISOString() };
    const f = setup([dayOld, broken], {}, (c) => (c.table === "messages" && c.op === "insert" ? "db down" : null));
    await processInboundEventsByIds(["e1", "e2"]);
    expect(f.tables.events.map((e) => e.status)).toEqual(["failed", "failed"]);
  });

  it("a button choice is kept with the message", async () => {
    const choice = { kind: "button", id: "fees_au", title: "Fees" };
    const f = setup([event("e1", { content_text: "Fees", interactive_reply: choice })]);
    await processInboundEventsByIds(["e1"]);
    expect(inbound(f)[0]).toMatchObject({ content_text: "Fees", interactive_reply: choice });
  });
});

describe("STOP and START from a student", () => {
  it("STOP is saved, turns the AI off, is confirmed once, leaves a team note, and nothing else answers it", async () => {
    const f = setup([event("e1", { content_text: "STOP" }), event("e2", { content_text: "STOP" })]);
    await processInboundEventsByIds(["e1"]);
    await processInboundEventsByIds(["e2"]);
    expect(f.tables.inbox_opt_outs).toHaveLength(1);
    expect(f.tables.conversations[0].ai_autonomy).toBe("off");
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0][0]).toMatchObject({ content: STOP_CONFIRMATION, optOutConfirmation: true, author: { type: "ai_agent" } });
    expect(f.tables.messages.filter((m) => m.content_text === STOP_NOTE)).toHaveLength(1);
    expect(dispatchVisitorTurn).not.toHaveBeenCalled();
    expect(f.tables.conversations[0].unread_count).toBe(1); // counselors still see it
  });

  it("a tapped STOP button works like the typed word", async () => {
    const f = setup([event("e1", { content_text: "No more offers", interactive_reply: { kind: "button", id: "STOP", title: "No more offers" } })]);
    await processInboundEventsByIds(["e1"]);
    expect(f.tables.inbox_opt_outs).toHaveLength(1);
  });

  it("STOP can't be saved → not finished, retried, then saved and confirmed once", async () => {
    let down = true;
    const f = setup([event("e1", { content_text: "STOP" })], {}, (c) => (down && c.table === "inbox_opt_outs" ? "db down" : null));
    await processInboundEventsByIds(["e1"]);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(f.tables.events[0].status).toBe("pending");
    down = false;
    await processInboundEventsByIds(["e1"]);
    expect(f.tables.inbox_opt_outs).toHaveLength(1);
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(f.tables.events[0].status).toBe("completed");
  });

  it("START is confirmed, and marketing stays off", async () => {
    const f = setup([event("e1", { content_text: "STOP" }), event("e2", { content_text: "START", provider_message_id: "wamid.2", provider_timestamp: LATER })]);
    await processInboundEventsByIds(["e1"]);
    await processInboundEventsByIds(["e2"]);
    expect(sendMessage.mock.calls[1][0]).toMatchObject({ content: START_CONFIRMATION });
    expect(f.tables.inbox_opt_outs[0]).toMatchObject({ automated_stopped_at: null, marketing_stopped_at: AT });
  });

  it("a confirmation that can't be sent never undoes the STOP", async () => {
    sendMessage.mockRejectedValue(new Error("Meta is down"));
    const f = setup([event("e1", { content_text: "STOP" })]);
    await processInboundEventsByIds(["e1"]);
    expect(f.tables.inbox_opt_outs).toHaveLength(1);
    expect(f.tables.events[0].status).toBe("completed");
  });

  it("STOP covers a chat known by phone even when this message carries only the user id", async () => {
    const BS = "NP.1763000000000000001";
    const f = setup([event("e1", { content_text: "STOP", external_contact_id: BS, contact_phone: null, contact_bsuid: BS })], {
      conversations: [{ id: "c1", tenant_id: "t1", channel_id: "ch1", external_contact_id: PHONE, contact_phone: `+${PHONE}`, unread_count: 0, meta: { wa_bsuid: BS } }],
    });
    await processInboundEventsByIds(["e1"]);
    expect(f.tables.inbox_opt_outs.map((r) => r.contact_key).sort()).toEqual([PHONE, BS].sort());
  });

  it("a sentence with the word stop, a photo caption, and the website chat are ordinary messages", async () => {
    const f = setup([
      event("e1", { content_text: "I want to stop my IELTS class" }),
      event("e2", { content_text: "stop", provider_message_id: "wamid.2", attachments: [{ type: "image", providerMediaId: "x", mimeType: null, filename: null }] }),
      event("e3", { content_text: "STOP", provider_message_id: "cw.3", provider: "chatwoot" }),
    ]);
    for (const id of ["e1", "e2", "e3"]) await processInboundEventsByIds([id]);
    expect(f.tables.inbox_opt_outs ?? []).toHaveLength(0);
    expect(sendMessage).not.toHaveBeenCalled();
    expect(dispatchVisitorTurn).toHaveBeenCalledTimes(3);
  });
});
