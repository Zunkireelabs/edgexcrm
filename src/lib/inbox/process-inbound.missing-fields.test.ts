// EDGEX-275: an inbound event missing a required field fails with the KEY NAMES, never values. Mocked, no DB.
import { describe, it, expect, vi } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";

const createServiceClientMock = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: createServiceClientMock }));

describe("processOneEvent — missing required fields", () => {
  it("names the missing keys, doesn't crash the run, and creates no conversation", async () => {
    const fake = fakeSupabase({
      events: [{
        id: "e1", tenant_id: "t1", type: "inbox.inbound_received", status: "pending", attempts: 0,
        payload: { channel_id: "ch1", tenant_id: "t1", external_contact_id: "", provider_message_id: "wamid.secret", content_text: "hi" },
      }],
      conversations: [],
    });
    createServiceClientMock.mockResolvedValue(fake.db);
    const { processInboundEventsByIds } = await import("./process-inbound");

    const result = await processInboundEventsByIds(["e1"]);

    expect(result).toMatchObject({ processed: 0, errors: 1 });
    const error = String(fake.tables.events[0].last_error);
    expect(error).toContain("missing required fields: external_contact_id");
    expect(error).not.toContain("wamid.secret");
    expect(fake.tables.conversations).toHaveLength(0);
  });
});
