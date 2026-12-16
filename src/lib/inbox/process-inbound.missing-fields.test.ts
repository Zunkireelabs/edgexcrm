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

describe("processOneEvent — preview for media-only messages (EDGEX-278)", () => {
  it("a new conversation whose first message is a photo gets the label, and a later document bumps it", async () => {
    const base = { channel_id: "ch1", tenant_id: "t1", external_contact_id: "977", provider: "whatsapp", content_text: null };
    const fake = fakeSupabase({
      events: [
        { id: "e1", tenant_id: "t1", type: "inbox.inbound_received", status: "pending", attempts: 0,
          payload: { ...base, provider_message_id: "w1", attachments: [{ type: "image", providerMediaId: "m1", mimeType: "image/jpeg", filename: null }] } },
        { id: "e2", tenant_id: "t1", type: "inbox.inbound_received", status: "pending", attempts: 0,
          payload: { ...base, provider_message_id: "w2", attachments: [{ type: "document", providerMediaId: "m2", mimeType: "application/pdf", filename: "cv.pdf" }] } },
      ],
      conversations: [],
      messages: [],
    });
    createServiceClientMock.mockResolvedValue(fake.db);
    const { processInboundEventsByIds } = await import("./process-inbound");

    await processInboundEventsByIds(["e1"]);
    expect(fake.tables.conversations[0]?.last_message_preview).toBe("Photo");
    await processInboundEventsByIds(["e2"]);
    expect(fake.tables.conversations[0]?.last_message_preview).toBe("Document · cv.pdf");
  });
});
