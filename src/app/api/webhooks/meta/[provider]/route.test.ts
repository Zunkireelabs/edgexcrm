import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NextRequest } from "next/server";
import { fakeSupabase, type FakeCall } from "@/test/fake-supabase";

// S2-B (docs/WHATSAPP-GOLIVE-SONNET-BRIEF.md): the webhook used to only enqueue an
// inbox.inbound_received event and fast-ack — nothing drained the queue until the */15
// Inngest cron ran, up to 15 minutes later. Now it schedules processInboundEventsByIds
// for exactly the event(s) THIS call enqueued via Next's after(), which must run AFTER
// the 200 response is already on the wire and must never be able to change that response
// even if it throws.

const getAdapterMock = vi.fn();
const processInboundEventsByIdsMock = vi.fn();
const afterMock = vi.fn();
const createServiceClientMock = vi.fn();
const loggerInfoMock = vi.fn();

vi.mock("@/lib/inbox/adapters", () => ({ getAdapter: getAdapterMock }));
vi.mock("@/lib/inbox/process-inbound", () => ({ processInboundEventsByIds: processInboundEventsByIdsMock }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: createServiceClientMock }));
vi.mock("@/lib/logger", () => ({ logger: { info: loggerInfoMock, warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));
vi.mock("next/server", async (importOriginal) => {
  const actual = await importOriginal<typeof import("next/server")>();
  return { ...actual, after: afterMock };
});

function fakeAdapter(overrides: Partial<ReturnType<typeof baseAdapter>> = {}) {
  return { ...baseAdapter(), ...overrides };
}

function baseAdapter() {
  return {
    provider: "whatsapp" as const,
    verifySignature: () => true,
    parseStatusEvent: () => [],
    parseInboundEvent: () => [
      {
        externalContactId: "9779800000001",
        contactPhone: "+9779800000001",
        contactDisplayName: null,
        providerMessageId: "wamid.1",
        providerTimestamp: new Date().toISOString(),
        contentText: "hello",
        attachments: [] as unknown[],
        channelRef: "phone-number-id-1",
      },
    ],
  };
}

function fakeDb(opts: { channelActive?: boolean; insertFails?: boolean } = {}) {
  const inserted: { id: string }[] = [];
  const db = {
    from(table: string) {
      if (table === "inbox_channels") {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                maybeSingle: () =>
                  Promise.resolve({
                    data:
                      opts.channelActive === false
                        ? null
                        : { id: "channel-1", tenant_id: "tenant-1", provider: "whatsapp", external_account_id: "phone-number-id-1", status: "active" },
                    error: null,
                  }),
              }),
            }),
          }),
        };
      }
      if (table === "events") {
        return {
          insert: () => ({
            select: () => ({
              single: () => {
                if (opts.insertFails) return Promise.resolve({ data: null, error: { message: "insert failed" } });
                const row = { id: `event-${inserted.length + 1}` };
                inserted.push(row);
                return Promise.resolve({ data: row, error: null });
              },
            }),
          }),
        };
      }
      if (table === "messages") {
        // Status-callback path, unused by these inbound-message tests.
        return { select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: null, error: null }) }) }) };
      }
      throw new Error(`unexpected table: ${table}`);
    },
  };
  return { db, inserted };
}

function fakeReq(): NextRequest {
  return {
    headers: { get: () => "sha256=deadbeef" },
    arrayBuffer: () => Promise.resolve(new TextEncoder().encode("{}").buffer),
  } as unknown as NextRequest;
}

const params = Promise.resolve({ provider: "whatsapp" });

describe("POST /api/webhooks/meta/[provider] — S2-B near-instant inbound", () => {
  beforeEach(() => {
    getAdapterMock.mockReset();
    processInboundEventsByIdsMock.mockReset();
    processInboundEventsByIdsMock.mockResolvedValue({ processed: 1, skipped: 0, errors: 0 });
    afterMock.mockReset();
    createServiceClientMock.mockReset();
    loggerInfoMock.mockReset();
  });

  it("logs 'meta webhook: accepted' with the parsed message/status counts before enqueuing", async () => {
    getAdapterMock.mockReturnValue(fakeAdapter());
    const { db } = fakeDb();
    createServiceClientMock.mockResolvedValue(db);

    const { POST } = await import("./route");
    await POST(fakeReq(), { params });

    expect(loggerInfoMock).toHaveBeenCalledWith(
      expect.objectContaining({ provider: "whatsapp", messageCount: 1, statusUpdateCount: 0 }),
      "meta webhook: accepted"
    );
  });

  it("acks 200 immediately and schedules after() with exactly the event id(s) it just enqueued", async () => {
    getAdapterMock.mockReturnValue(fakeAdapter());
    const { db } = fakeDb();
    createServiceClientMock.mockResolvedValue(db);

    const { POST } = await import("./route");
    const res = await POST(fakeReq(), { params });
    const body = (await res.json()) as { received: boolean; enqueued: number };

    expect(res.status).toBe(200);
    expect(body).toEqual({ received: true, enqueued: 1 });

    // after() was scheduled but its callback has NOT run yet — the response above
    // already resolved without waiting on it.
    expect(afterMock).toHaveBeenCalledTimes(1);
    expect(processInboundEventsByIdsMock).not.toHaveBeenCalled();

    const scheduled = afterMock.mock.calls[0][0] as () => Promise<void>;
    await scheduled();
    expect(processInboundEventsByIdsMock).toHaveBeenCalledWith(["event-1"]);
  });

  it("a throwing after() callback never changes the already-sent response", async () => {
    getAdapterMock.mockReturnValue(fakeAdapter());
    const { db } = fakeDb();
    createServiceClientMock.mockResolvedValue(db);
    processInboundEventsByIdsMock.mockRejectedValue(new Error("boom"));

    const { POST } = await import("./route");
    const res = await POST(fakeReq(), { params });
    expect(res.status).toBe(200);

    const scheduled = afterMock.mock.calls[0][0] as () => Promise<void>;
    // Must not throw out of the scheduled callback itself (Meta is long gone by the
    // time this runs) — the route wraps it in its own try/catch.
    await expect(scheduled()).resolves.toBeUndefined();
  });

  it("no active channel for the message → nothing enqueued, after() never scheduled", async () => {
    getAdapterMock.mockReturnValue(fakeAdapter());
    const { db } = fakeDb({ channelActive: false });
    createServiceClientMock.mockResolvedValue(db);

    const { POST } = await import("./route");
    const res = await POST(fakeReq(), { params });
    const body = (await res.json()) as { received: boolean; enqueued: number };

    expect(res.status).toBe(200);
    expect(body.enqueued).toBe(0);
    expect(afterMock).not.toHaveBeenCalled();
  });

  it("a failed event insert is answered 500 so Meta sends it again, and nothing is scheduled (EDGEX-274)", async () => {
    getAdapterMock.mockReturnValue(fakeAdapter());
    const { db } = fakeDb({ insertFails: true });
    createServiceClientMock.mockResolvedValue(db);

    const { POST } = await import("./route");
    const res = await POST(fakeReq(), { params });
    const body = (await res.json()) as { received: boolean; enqueued: number };

    expect(res.status).toBe(500);
    expect(body.enqueued).toBe(0);
    expect(afterMock).not.toHaveBeenCalled();
  });
});

// EDGEX-264: statuses are matched inside their own channel; failed is applied; early statuses are parked.
describe("POST /api/webhooks/meta/[provider] — status callbacks (EDGEX-264)", () => {
  const CHANNELS = [
    { id: "ch1", tenant_id: "t1", provider: "whatsapp", external_account_id: "phone-1", status: "active" },
    { id: "ch2", tenant_id: "t2", provider: "whatsapp", external_account_id: "phone-2", status: "active" },
  ];

  async function post(statuses: Record<string, unknown>[], messages: Record<string, unknown>[]) {
    getAdapterMock.mockReturnValue(fakeAdapter({ parseStatusEvent: () => statuses as never, parseInboundEvent: () => [] }));
    const fake = fakeSupabase({ inbox_channels: CHANNELS, messages, events: [] });
    createServiceClientMock.mockResolvedValue(fake.db);
    const { POST } = await import("./route");
    const res = await POST(fakeReq(), { params });
    return { res, fake };
  }

  beforeEach(() => {
    getAdapterMock.mockReset();
    createServiceClientMock.mockReset();
    afterMock.mockReset();
  });

  const failed = (id: string, channelRef = "phone-1") => ({
    providerMessageId: id,
    status: "failed",
    timestamp: null,
    channelRef,
    errorCode: 131026,
    errorMessage: "Message undeliverable",
  });

  it("failed sets status and a plain-English [code] error", async () => {
    const { res, fake } = await post([failed("wamid.1")], [{ id: "m1", channel_id: "ch1", provider_message_id: "wamid.1", status: "sent" }]);
    expect(res.status).toBe(200);
    expect(fake.tables.messages[0]).toMatchObject({ status: "failed", error: expect.stringMatching(/^\[131026\] WhatsApp couldn't deliver/) });
  });

  it("failed after read is ignored", async () => {
    const { fake } = await post([failed("wamid.1")], [{ id: "m1", channel_id: "ch1", provider_message_id: "wamid.1", status: "read" }]);
    expect(fake.tables.messages[0].status).toBe("read");
    expect(fake.tables.events).toHaveLength(0);
  });

  it("the same delivered status twice is applied once (idempotent)", async () => {
    const delivered = { providerMessageId: "wamid.1", status: "delivered", timestamp: "2026-12-13T10:00:00.000Z", channelRef: "phone-1" };
    const { fake } = await post([delivered, delivered], [{ id: "m1", channel_id: "ch1", provider_message_id: "wamid.1", status: "sent" }]);
    expect(fake.tables.messages[0].status).toBe("delivered");
    expect(fake.calls.filter((c) => c.table === "messages" && c.op === "update")).toHaveLength(1);
  });

  it("a wamid that exists only under another channel is untouched and parked for its own channel", async () => {
    const { fake } = await post([failed("wamid.1", "phone-1")], [{ id: "m2", channel_id: "ch2", provider_message_id: "wamid.1", status: "sent" }]);
    expect(fake.tables.messages[0].status).toBe("sent");
    expect(fake.tables.events).toEqual([
      expect.objectContaining({ type: "inbox.status_pending", entity_type: "inbox_channel", entity_id: "ch1", tenant_id: "t1", status: "pending" }),
    ]);
  });

  it("an unknown channelRef → nothing applied, nothing parked", async () => {
    const { fake } = await post([failed("wamid.1", "phone-unknown")], [{ id: "m1", channel_id: "ch1", provider_message_id: "wamid.1", status: "sent" }]);
    expect(fake.tables.messages[0].status).toBe("sent");
    expect(fake.tables.events).toHaveLength(0);
  });

  it("a status for an inactive channel is not applied and nothing is parked", async () => {
    CHANNELS[0].status = "disconnected";
    try {
      const { fake } = await post([failed("wamid.1")], [{ id: "m1", channel_id: "ch1", provider_message_id: "wamid.1", status: "sent" }]);
      expect(fake.tables.messages[0].status).toBe("sent");
      expect(fake.tables.events).toHaveLength(0);
    } finally {
      CHANNELS[0].status = "active";
    }
  });

  it("an unknown wamid → exactly one inbox.status_pending event carrying the status", async () => {
    const s = failed("wamid.early");
    const { res, fake } = await post([s], []);
    expect(res.status).toBe(200);
    expect(fake.tables.events).toHaveLength(1);
    expect(fake.tables.events[0]).toMatchObject({ type: "inbox.status_pending", entity_id: "ch1", payload: s });
  });
});

// EDGEX-274: we only tell Meta "received" when everything in the delivery is saved. A 500 makes Meta send it again.
describe("POST /api/webhooks/meta/[provider] — nothing is lost when the database fails", () => {
  const CHANNEL = { id: "ch1", tenant_id: "t1", provider: "whatsapp", external_account_id: "phone-1", status: "active" };
  const message = (id: string, over: Record<string, unknown> = {}) => ({
    externalContactId: "977980", contactPhone: "+977980", contactDisplayName: null, providerMessageId: id, providerTimestamp: null,
    contentText: "hi", attachments: [], channelRef: "phone-1", ...over,
  });
  async function post(adapter: Record<string, unknown>, fail?: (c: FakeCall) => string | { code: string; message: string } | null, channels = [CHANNEL]) {
    getAdapterMock.mockReturnValue(fakeAdapter({ parseInboundEvent: () => [], ...adapter } as never));
    const fake = fakeSupabase({ inbox_channels: channels, messages: [], events: [] }, { fail });
    createServiceClientMock.mockResolvedValue(fake.db);
    const { POST } = await import("./route");
    return { res: await POST(fakeReq(), { params }), fake };
  }
  beforeEach(() => {
    getAdapterMock.mockReset();
    createServiceClientMock.mockReset();
    afterMock.mockReset();
  });

  it("the channel can't be looked up → 500, not a silent drop", async () => {
    const { res, fake } = await post({ parseInboundEvent: () => [message("w1")] }, (c) => (c.table === "inbox_channels" ? "db down" : null));
    expect(res.status).toBe(500);
    expect(fake.tables.events).toHaveLength(0);
  });

  it("one of two messages can't be saved → 500, and the saved one is still processed now", async () => {
    let inserts = 0;
    const { res, fake } = await post({ parseInboundEvent: () => [message("w1"), message("w2")] }, (c) => (c.op === "insert" && ++inserts === 2 ? "db down" : null));
    expect(res.status).toBe(500);
    expect(fake.tables.events).toHaveLength(1);
    expect(afterMock).toHaveBeenCalledTimes(1);
  });

  it("a delivery status that can't be saved → 500, even with no message in the delivery", async () => {
    const status = { providerMessageId: "w9", status: "read", timestamp: null, channelRef: "phone-1" };
    const { res } = await post({ parseStatusEvent: () => [status] }, (c) => (c.table === "events" ? "db down" : null));
    expect(res.status).toBe(500);
  });

  it("a number we don't serve, or a payload we can't read, stays 200: sending it again would not help", async () => {
    expect((await post({ parseInboundEvent: () => [message("w1")] }, undefined, [])).res.status).toBe(200);
    expect((await post({ parseInboundEvent: () => { throw new Error("odd payload"); } })).res.status).toBe(200);
  });

  it("a message the database can never store is logged and acked 200, not resent for days", async () => {
    const { res } = await post({ parseInboundEvent: () => [message("w1")] }, (c) => (c.op === "insert" ? { code: "22P05", message: "unsupported Unicode escape sequence" } : null));
    expect(res.status).toBe(200);
  });

  it("an invisible NUL character is dropped before anything is saved; a typed \\\\u0000 is left alone", async () => {
    const parse = vi.fn(() => []);
    getAdapterMock.mockReturnValue(fakeAdapter({ parseInboundEvent: parse } as never));
    createServiceClientMock.mockResolvedValue(fakeSupabase().db);
    const raw = JSON.stringify({ a: "he\u0000llo", b: "\\u0000" });
    const { POST } = await import("./route");
    await POST({ headers: { get: () => "x" }, arrayBuffer: () => Promise.resolve(new TextEncoder().encode(raw).buffer) } as unknown as NextRequest, { params });
    expect(parse).toHaveBeenCalledWith({ a: "hello", b: "\\u0000" });
  });

  it("a bad signature is refused before anything is read or saved", async () => {
    const { res, fake } = await post({ verifySignature: () => false, parseInboundEvent: () => [message("w1")] });
    expect(res.status).toBe(403);
    expect(fake.calls).toHaveLength(0);
  });

  it("the button choice and the number's own tenant go into the queue", async () => {
    const choice = { kind: "button", id: "STOP", title: "Stop" };
    const { fake } = await post({ parseInboundEvent: () => [message("w1", { interactiveReply: choice })] });
    expect(fake.tables.events[0]).toMatchObject({ tenant_id: "t1", payload: { interactive_reply: choice, tenant_id: "t1" } });
  });
});
