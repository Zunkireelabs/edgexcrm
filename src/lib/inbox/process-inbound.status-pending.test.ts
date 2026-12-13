// EDGEX-264: processPendingStatuses applies parked statuses once their message row exists.
// Mocked (no DB): process-inbound.test.ts is DB-backed, this one isn't.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";

const createServiceClientMock = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: createServiceClientMock }));

const pending = (id: string, wamid: string, attempts = 0) => ({
  id,
  type: "inbox.status_pending",
  status: "pending",
  entity_type: "inbox_channel",
  entity_id: "ch1",
  attempts,
  created_at: `2026-12-13T10:00:0${id.slice(-1)}.000Z`,
  payload: { providerMessageId: wamid, status: "failed", timestamp: null, channelRef: "phone-1", errorCode: 131026, errorMessage: "x" },
});

describe("processPendingStatuses", () => {
  beforeEach(() => createServiceClientMock.mockReset());

  it("applies a pending status once its row exists, then completes the event", async () => {
    const fake = fakeSupabase({
      events: [pending("e1", "wamid.1")],
      messages: [{ id: "m1", channel_id: "ch1", provider_message_id: "wamid.1", status: "sent" }],
    });
    createServiceClientMock.mockResolvedValue(fake.db);
    const { processPendingStatuses } = await import("./process-inbound");

    const r = await processPendingStatuses();
    expect(r).toEqual({ applied: 1, waiting: 0, failed: 0, errors: 0 });
    expect(fake.tables.messages[0].status).toBe("failed");
    expect(fake.tables.events[0].status).toBe("completed");
  });

  it("not found: attempts +1 and stays pending; on the 3rd try it is marked failed", async () => {
    const fake = fakeSupabase({ events: [pending("e1", "wamid.missing")], messages: [] });
    createServiceClientMock.mockResolvedValue(fake.db);
    const { processPendingStatuses } = await import("./process-inbound");

    expect(await processPendingStatuses()).toMatchObject({ waiting: 1, failed: 0 });
    expect(fake.tables.events[0]).toMatchObject({ attempts: 1, status: "pending" });
    await processPendingStatuses();
    expect(fake.tables.events[0]).toMatchObject({ attempts: 2, status: "pending" });
    expect(await processPendingStatuses()).toMatchObject({ waiting: 0, failed: 1 });
    expect(fake.tables.events[0]).toMatchObject({ attempts: 3, status: "failed" });
    // A failed event is never picked up again.
    expect(await processPendingStatuses()).toEqual({ applied: 0, waiting: 0, failed: 0, errors: 0 });
  });

  it("a skipped status (e.g. failed after read) still completes its event", async () => {
    const fake = fakeSupabase({
      events: [pending("e1", "wamid.1")],
      messages: [{ id: "m1", channel_id: "ch1", provider_message_id: "wamid.1", status: "read" }],
    });
    createServiceClientMock.mockResolvedValue(fake.db);
    const { processPendingStatuses } = await import("./process-inbound");
    await processPendingStatuses();
    expect(fake.tables.messages[0].status).toBe("read");
    expect(fake.tables.events[0].status).toBe("completed");
  });

  it("never touches inbox.inbound_received events", async () => {
    const inbound = { id: "in1", type: "inbox.inbound_received", status: "pending", attempts: 0, entity_id: "ch1", payload: {} };
    const fake = fakeSupabase({ events: [inbound], messages: [] });
    createServiceClientMock.mockResolvedValue(fake.db);
    const { processPendingStatuses } = await import("./process-inbound");
    expect(await processPendingStatuses()).toEqual({ applied: 0, waiting: 0, failed: 0, errors: 0 });
    expect(fake.tables.events[0]).toEqual(inbound);
  });
});
