// EDGEX-267: sendMessage never leaves a row stuck on "queued" by its own doing, and a swept (uncertain) row still heals when a
// late "sent" write or a Meta status arrives. Mocked supabase + adapter, no DB, no Meta.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";

const createServiceClientMock = vi.fn();
const getAdapterMock = vi.fn();
const counselorMock = vi.fn();
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };

vi.mock("@/lib/supabase/server", () => ({ createServiceClient: createServiceClientMock }));
vi.mock("./adapters", () => ({ getAdapter: getAdapterMock }));
vi.mock("./crypto", () => ({ decryptToken: (t: string) => t }));
vi.mock("./claim", () => ({ counselorFirstNameFor: counselorMock }));
vi.mock("@/lib/logger", () => ({ logger: log }));

const adapterSend = vi.fn();
const CONV = { id: "conv-1", tenant_id: "t1", channel_id: "channel-1", provider: "chatwoot", external_contact_id: "x", contact_phone: null, contact_display_name: "S", lead_id: null, ai_autonomy: "off" };
const CHANNEL = { id: "channel-1", tenant_id: "t1", provider: "chatwoot", external_account_id: "a", display_name: "W", status: "active", access_token: "tok", webhook_verify_token_hash: null, meta: {} };

type Fake = ReturnType<typeof fakeSupabase>;
// Makes the first N updates that set status "sent" answer with a database error (supabase-js returns {error}, it doesn't throw).
function withFailingSentSaves(fake: Fake, times: number) {
  let left = times;
  return {
    ...fake,
    db: {
      from(table: string) {
        const b = fake.db.from(table);
        if (table !== "messages") return b;
        const update = b.update.bind(b);
        b.update = ((p: Record<string, unknown>) => {
          if (p?.status === "sent" && left > 0) {
            left--;
            const failing = { eq: () => failing, then: (res: (v: unknown) => unknown) => Promise.resolve({ data: null, error: { message: "db blip" } }).then(res) };
            return failing;
          }
          return update(p);
        }) as typeof b.update;
        return b;
      },
    },
  };
}

function setup(extraMessages: Record<string, unknown>[] = [], failSentSaves = 0) {
  const fake = fakeSupabase({ conversations: [{ ...CONV }], inbox_channels: [{ ...CHANNEL }], messages: extraMessages, events: [] });
  const wrapped = failSentSaves ? withFailingSentSaves(fake, failSentSaves) : fake;
  createServiceClientMock.mockResolvedValue(wrapped.db);
  return fake;
}

const input = (o: Record<string, unknown> = {}) => ({
  tenantId: "t1", conversationId: "conv-1", content: "hello", author: { type: "human_agent" as const, userId: "u1" }, ...o,
});
async function send(o: Record<string, unknown> = {}) {
  const { sendMessage } = await import("./send-message");
  return sendMessage(input(o) as never);
}

beforeEach(() => {
  vi.clearAllMocks();
  adapterSend.mockReset().mockResolvedValue({ providerMessageId: "wamid.1" });
  counselorMock.mockReset().mockResolvedValue("Asha");
  getAdapterMock.mockReturnValue({ capabilities: { requiresTemplateOutsideWindow: false, sessionWindowHours: null }, sendMessage: adapterSend });
});

describe("queued_at (condition 1)", () => {
  it("a new message is stamped queued_at on insert", async () => {
    const fake = setup();
    await send();
    const insert = fake.calls.find((c) => c.op === "insert" && c.table === "messages");
    expect(typeof (insert?.payload as { queued_at?: string }).queued_at).toBe("string");
    expect(Number.isNaN(Date.parse((insert?.payload as { queued_at: string }).queued_at))).toBe(false);
  });

  it("approving an old draft stamps queued_at NOW (created_at stays old)", async () => {
    const fake = setup([{ id: "d1", tenant_id: "t1", conversation_id: "conv-1", direction: "outbound", status: "draft", created_at: "2026-12-01T00:00:00.000Z", content_text: "hi" }]);
    await send({ fromDraftMessageId: "d1" });
    const flip = fake.calls.find((c) => c.op === "update" && (c.payload as { status?: string }).status === "queued");
    expect((flip?.payload as { queued_at?: string }).queued_at).toBeTruthy();
    expect(fake.tables.messages[0].created_at).toBe("2026-12-01T00:00:00.000Z");
  });

  it("a retry stamps queued_at when it flips failed → queued", async () => {
    const fake = setup([{ id: "f1", tenant_id: "t1", conversation_id: "conv-1", direction: "outbound", status: "failed", error: "[131056] slow down", attachments: [], content_text: "hi" }]);
    const res = await send({ retryMessageId: "f1" });
    expect(res.status).toBe("sent");
    const flip = fake.calls.find((c) => c.op === "update" && (c.payload as { status?: string }).status === "queued");
    expect((flip?.payload as { queued_at?: string }).queued_at).toBeTruthy();
  });
});

describe("a throw before the provider call (condition 7)", () => {
  it("counselorFirstNameFor throws → the row is failed (not stuck on queued), the provider is never called", async () => {
    counselorMock.mockRejectedValue(new Error("profiles down"));
    const fake = setup();
    const res = await send();
    expect(res.status).toBe("failed");
    expect(res.retryable).toBe(false);
    expect(adapterSend).not.toHaveBeenCalled();
    expect(fake.tables.messages[0].status).toBe("failed");
    expect(String(fake.tables.messages[0].error)).toContain("Nothing was sent");
  });
});

describe("the provider call", () => {
  it("a provider error → failed, as before", async () => {
    adapterSend.mockRejectedValue(new Error("nope"));
    const fake = setup();
    const res = await send();
    expect(res.status).toBe("failed");
    expect(fake.tables.messages[0].status).toBe("failed");
    expect(adapterSend).toHaveBeenCalledTimes(1);
  });

  it("the final 'sent' save fails once → logged, saved again, still sent, provider called ONCE", async () => {
    const fake = setup([], 1);
    const res = await send();
    expect(res.status).toBe("sent");
    expect(adapterSend).toHaveBeenCalledTimes(1);
    expect(fake.tables.messages[0]).toMatchObject({ status: "sent", provider_message_id: "wamid.1" });
    expect(log.error).toHaveBeenCalledWith(expect.objectContaining({ providerMessageId: "wamid.1" }), expect.stringContaining("retrying once"));
  });

  it("the final 'sent' save fails twice → logged loudly, no third try, the provider is still called once", async () => {
    const fake = setup([], 5);
    await send();
    expect(adapterSend).toHaveBeenCalledTimes(1);
    expect(fake.calls.filter((c) => c.op === "update" && (c.payload as { status?: string }).status === "sent")).toHaveLength(0); // both answered with an error
    expect(log.error).toHaveBeenCalledWith(expect.anything(), expect.stringContaining("after a retry"));
  });
});

describe("late status updates still work after a sweep (condition 5)", () => {
  async function sweepAt(plusMinutes: number) {
    const { failStuckQueuedMessages } = await import("./stuck-queued");
    return failStuckQueuedMessages(new Date(Date.now() + plusMinutes * 60_000));
  }

  it("5a: the sweeper marks the row failed while the send is in flight; the late 'sent' save then wins and stores the provider id", async () => {
    const fake = setup();
    adapterSend.mockImplementation(async () => {
      // Time has passed (an 11-minute stall), the sweeper runs, THEN the provider answers.
      expect((await sweepAt(11)).swept).toBe(1);
      expect(fake.tables.messages[0].status).toBe("failed");
      return { providerMessageId: "wamid.LATE" };
    });
    const res = await send();
    expect(res.status).toBe("sent");
    expect(fake.tables.messages[0]).toMatchObject({ status: "sent", provider_message_id: "wamid.LATE" });
  });

  it("5b: after that, Meta's delivered then read move the row forward (a delivered/read after a failed wins)", async () => {
    const fake = setup();
    adapterSend.mockImplementation(async () => {
      await sweepAt(11);
      return { providerMessageId: "wamid.LATE" };
    });
    await send();
    const { applyStatusUpdate } = await import("./status");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const db = fake.db as any;
    expect(await applyStatusUpdate(db, "channel-1", { providerMessageId: "wamid.LATE", status: "delivered", timestamp: "2026-12-14T12:01:00.000Z" })).toBe("applied");
    expect(fake.tables.messages[0].status).toBe("delivered");
    expect(await applyStatusUpdate(db, "channel-1", { providerMessageId: "wamid.LATE", status: "read", timestamp: "2026-12-14T12:02:00.000Z" })).toBe("applied");
    expect(fake.tables.messages[0].status).toBe("read");
  });

  it("5b': a swept row that already has a provider id (failed, no sent save) is lifted by a delivered webhook", async () => {
    const { applyStatusUpdate } = await import("./status");
    const fake = fakeSupabase({ messages: [{ id: "m1", channel_id: "channel-1", provider_message_id: "wamid.X", status: "failed", error: "We couldn't confirm this message was sent." }] });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(await applyStatusUpdate(fake.db as any, "channel-1", { providerMessageId: "wamid.X", status: "delivered", timestamp: null })).toBe("applied");
    expect(fake.tables.messages[0].status).toBe("delivered");
  });

  it("5c: a parked inbox.status_pending for that id waits, then applies once the id is stored", async () => {
    const fake = setup();
    fake.tables.events.push({
      id: "e1", type: "inbox.status_pending", status: "pending", entity_type: "inbox_channel", entity_id: "channel-1", attempts: 0,
      created_at: "2026-12-14T12:00:00.000Z",
      payload: { providerMessageId: "wamid.LATE", status: "delivered", timestamp: "2026-12-14T12:03:00.000Z", channelRef: "p", errorCode: null, errorMessage: null },
    });
    const { processPendingStatuses } = await import("./process-inbound");
    let before: Awaited<ReturnType<typeof processPendingStatuses>> | undefined;
    adapterSend.mockImplementation(async () => {
      await sweepAt(11);
      before = await processPendingStatuses(); // the row has no provider id yet
      return { providerMessageId: "wamid.LATE" };
    });
    await send();
    expect(before).toMatchObject({ applied: 0, waiting: 1 });
    expect(fake.tables.events[0]).toMatchObject({ status: "pending", attempts: 1 });
    const after = await processPendingStatuses(); // the id is stored now
    expect(after).toMatchObject({ applied: 1 });
    expect(fake.tables.events[0].status).toBe("completed");
    expect(fake.tables.messages[0].status).toBe("delivered");
  });
});
