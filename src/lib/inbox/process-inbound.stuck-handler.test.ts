import { describe, it, expect, vi } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";

// EDGEX-306: the student writes to a chat whose handler can't use the Inbox -> freed and reopened.

const createServiceClientMock = vi.fn();
const alerts = vi.hoisted(() => vi.fn<(n: { userId: string; title: string }) => Promise<void>>(async () => {}));
vi.mock("@/lib/notifications", async (orig) => ({ ...(await orig<typeof import("@/lib/notifications")>()), upsertThreadNotification: alerts }));
vi.mock("./send-message", () => ({ sendMessage: vi.fn(async () => ({ status: "sent" })) }));
const pendingAuth = vi.hoisted(() => ({ userId: "kim", tenantId: "t1", permissions: { allowedNavKeys: null } }));
vi.mock("@/lib/api/auth", () => ({ authenticateRequest: async () => pendingAuth }));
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

describe("freeing a stuck chat, more cases", () => {
  const run = async (over: { provider?: string; status?: string; text?: string; suspended?: boolean }) => {
    const provider = over.provider ?? "chatwoot";
    const fake = fakeSupabase({
      events: [{
        id: "e1", tenant_id: "t1", type: "inbox.inbound_received", status: "pending", attempts: 0,
        payload: { channel_id: "ch1", tenant_id: "t1", external_contact_id: "a", provider, provider_message_id: "m1", content_text: over.text ?? "hi", attachments: [], provider_timestamp: new Date().toISOString() },
      }],
      conversations: [{
        id: "c1", tenant_id: "t1", channel_id: "ch1", provider, external_contact_id: "a", status: over.status ?? "open", snoozed_until: "2027-01-01",
        assignee_type: "human", assigned_to_user_id: "pat", ai_autonomy: "off", unread_count: 0, lead_id: "l1", meta: {},
      }],
      inbox_channels: [{ id: "ch1", tenant_id: "t1", provider, meta: provider === "whatsapp" ? { accept_required: true } : {} }],
      tenant_users: [
        { tenant_id: "t1", user_id: "kim", role: "staff", branch_id: null, suspended_at: null, positions: null },
        { tenant_id: "t1", user_id: "pat", role: "staff", branch_id: null, suspended_at: over.suspended === false ? null : "2026-12-01", positions: null },
      ],
      branches: [],
      messages: [],
    });
    createServiceClientMock.mockResolvedValue(fake.db);
    alerts.mockClear();
    const { processInboundEventsByIds } = await import("./process-inbound");
    await processInboundEventsByIds(["e1"]);
    return fake;
  };

  it.each([
    ["an open chat", {}],
    ["a snoozed chat", { status: "snoozed" }],
    ["a WhatsApp chat with 'must accept' on", { provider: "whatsapp" }],
  ])("frees %s held by a suspended member", async (_name, over) => {
    const fake = await run(over);
    expect(fake.tables.conversations[0]).toMatchObject({ assignee_type: "unassigned", assigned_to_user_id: null, status: "open", snoozed_until: null });
  });

  it("the freed website chat is in the pop-up", async () => {
    await run({ status: "closed" });
    const { GET } = await import("@/app/(main)/api/v1/inbox/pending-claims/route");
    expect((await (await GET()).json()).data.map((c: { id: string }) => c.id)).toEqual(["c1"]);
  });

  it("asking for a person on WhatsApp then alerts the team", async () => {
    await run({ provider: "whatsapp", text: "I want to talk to a counselor" });
    expect(alerts.mock.calls.map(([n]) => [n.userId, n.title])).toContainEqual(["kim", "WhatsApp chat · waiting for a counselor"]);
  });
});
