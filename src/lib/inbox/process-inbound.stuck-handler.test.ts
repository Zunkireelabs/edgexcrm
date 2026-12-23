import { describe, it, expect, vi } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";

// EDGEX-306: the student writes to a chat whose handler can't use the Inbox -> freed and reopened.

const createServiceClientMock = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: createServiceClientMock }));

describe("processOneEvent — a handler who can't use the Inbox", () => {
  it("frees and reopens the closed chat; a working handler keeps theirs", async () => {
    const event = (id: string, contact: string) => ({
      id, tenant_id: "t1", type: "inbox.inbound_received", status: "pending", attempts: 0,
      payload: { channel_id: "ch1", tenant_id: "t1", external_contact_id: contact, provider: "chatwoot", provider_message_id: `m-${id}`, content_text: "hi", attachments: [] },
    });
    const chat = (contact: string, handler: string) => ({
      id: `c-${handler}`, tenant_id: "t1", channel_id: "ch1", external_contact_id: contact, status: "closed",
      assignee_type: "human", assigned_to_user_id: handler, ai_autonomy: "off", unread_count: 0, lead_id: "l1", meta: {},
    });
    const fake = fakeSupabase({
      events: [event("e1", "a"), event("e2", "b")],
      conversations: [chat("a", "gone"), chat("b", "kim")],
      tenant_users: [{ tenant_id: "t1", user_id: "kim", role: "staff", branch_id: null, suspended_at: null, positions: null }],
      branches: [],
      messages: [],
    });
    createServiceClientMock.mockResolvedValue(fake.db);
    const { processInboundEventsByIds } = await import("./process-inbound");

    await processInboundEventsByIds(["e1", "e2"]);

    expect(fake.tables.conversations[0]).toMatchObject({ assignee_type: "unassigned", assigned_to_user_id: null, status: "open" });
    expect(fake.tables.conversations[1]).toMatchObject({ assigned_to_user_id: "kim", status: "closed" });
  });
});
