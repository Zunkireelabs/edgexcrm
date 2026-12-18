// EDGEX-280: the website-chat auto lead is wired into inbound processing. Mocked database, no local DB needed.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";

const { createServiceClient, deps } = vi.hoisted(() => ({
  createServiceClient: vi.fn(),
  deps: { findExistingLead: vi.fn(), createLead: vi.fn(), linkConversation: vi.fn() },
}));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient }));
vi.mock("./website-chat/auto-lead-db", () => ({ websiteChatLeadDeps: vi.fn(() => deps) }));
vi.mock("./send-message", () => ({ sendMessage: vi.fn() }));
vi.mock("./media", () => ({ resolveAndStoreAttachments: vi.fn() }));
vi.mock("./crypto", () => ({ decryptToken: (t: string) => t }));
vi.mock("@/lib/inbox/ai-reply/dispatch", () => ({ dispatchVisitorTurn: vi.fn() }));
vi.mock("@/lib/inbox/ai-reply/callback-task", () => ({ updateCallbackTaskContact: vi.fn() }));
vi.mock("@/lib/inbox/inbound-recipients", () => ({ resolveInboundRecipients: async () => ({ userIds: ["u1"], title: "New message" }) }));
vi.mock("@/lib/notifications", () => ({ NotificationTypes: { INBOX_MESSAGE_RECEIVED: "x" }, upsertThreadNotification: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

import { processInboundEventsByIds } from "./process-inbound";

const event = (over: Record<string, unknown> = {}) => ({
  id: "e1", tenant_id: "t1", type: "inbox.inbound_received", status: "pending", attempts: 0,
  payload: {
    channel_id: "ch1", tenant_id: "t1", provider: "chatwoot", external_contact_id: "77", contact_phone: "+9779800000000", contact_email: null,
    contact_country: "UK", contact_display_name: "Asha Rai", provider_message_id: "cw.1", provider_timestamp: "2026-12-18T10:00:00.000Z",
    content_text: "hello", attachments: [], ...over,
  },
});
const chat = (over: Record<string, unknown> = {}) => ({
  id: "c1", tenant_id: "t1", channel_id: "ch1", external_contact_id: "77", provider: "chatwoot", lead_id: null, unread_count: 0,
  contact_display_name: "Asha Rai", contact_phone: "+9779800000000", meta: { contact_country: "UK" }, ...over,
});

function run(ev: ReturnType<typeof event>, convs: Record<string, unknown>[]) {
  const fake = fakeSupabase({ events: [ev], conversations: convs, messages: [], leads: [], inbox_channels: [{ id: "ch1" }] }, { unique: { messages: ["channel_id", "provider_message_id"] } });
  createServiceClient.mockResolvedValue(fake.db);
  return processInboundEventsByIds(["e1"]);
}

beforeEach(() => {
  vi.clearAllMocks();
  deps.findExistingLead.mockResolvedValue(null);
  deps.createLead.mockResolvedValue("lead-9");
  deps.linkConversation.mockResolvedValue(true);
});

describe("website chat auto lead, as inbound processing calls it", () => {
  it("a chat with name + country + phone gets its lead made on the message", async () => {
    await run(event(), [chat()]);
    expect(deps.createLead).toHaveBeenCalledTimes(1);
    expect(deps.createLead.mock.calls[0][0]).toMatchObject({ first_name: "Asha", last_name: "Rai", phone: "+9779800000000", countries: ["UK"], intake_source: "website", intake_medium: "chat" });
    expect(deps.linkConversation).toHaveBeenCalledWith("lead-9");
  });

  it("a chat that is not ready (generated name, or no country) makes nothing", async () => {
    await run(event({ contact_display_name: "bold-fog-123" }), [chat({ contact_display_name: "bold-fog-123" })]);
    await run(event({ contact_country: null }), [chat({ meta: {} })]);
    expect(deps.createLead).not.toHaveBeenCalled();
    expect(deps.linkConversation).not.toHaveBeenCalled();
  });

  it("a chat that already has a lead is left alone", async () => {
    await run(event(), [chat({ lead_id: "lead-1" })]);
    expect(deps.findExistingLead).not.toHaveBeenCalled();
    expect(deps.createLead).not.toHaveBeenCalled();
  });

  it("a WhatsApp conversation never goes through it", async () => {
    await run(event({ provider: "whatsapp" }), [chat({ provider: "whatsapp" })]);
    expect(deps.findExistingLead).not.toHaveBeenCalled();
    expect(deps.createLead).not.toHaveBeenCalled();
  });

  it("an existing lead for this phone is linked, not duplicated", async () => {
    deps.findExistingLead.mockResolvedValue("lead-old");
    await run(event(), [chat()]);
    expect(deps.createLead).not.toHaveBeenCalled();
    expect(deps.linkConversation).toHaveBeenCalledWith("lead-old");
  });
});
