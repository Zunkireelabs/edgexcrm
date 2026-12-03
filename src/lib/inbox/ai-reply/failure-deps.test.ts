import { describe, it, expect, vi, beforeEach } from "vitest";

const updates: { table: string; payload: Record<string, unknown> }[] = [];
const notify = vi.fn();
let conversation: Record<string, unknown> | null;

vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));
vi.mock("./deps", () => ({ realAiReplyDeps: () => ({ loadState: vi.fn(), stillUnowned: vi.fn(), sendAi: vi.fn() }) }));
vi.mock("@/lib/notifications", () => ({ NotificationTypes: { INBOX_MESSAGE_RECEIVED: "inbox_message_received" }, upsertThreadNotification: (a: unknown) => notify(a) }));
vi.mock("@/lib/inbox/inbound-recipients", () => ({ resolveInboundRecipients: vi.fn().mockResolvedValue({ userIds: ["u1", "u2"] }) }));
vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: async () => ({
    from: (table: string) => {
      const chain: Record<string, unknown> = {};
      let payload: Record<string, unknown> | null = null;
      const api = {
        select: () => api,
        eq: () => api,
        or: () => api,
        update: (p: Record<string, unknown>) => ((payload = p), api),
        maybeSingle: async () => {
          if (payload) {
            updates.push({ table, payload });
            return { data: { id: "c1" } };
          }
          return { data: conversation };
        },
      };
      void chain;
      return api;
    },
  }),
}));

import { realFailureDeps } from "./failure-deps";

beforeEach(() => {
  updates.length = 0;
  notify.mockClear();
  conversation = { meta: { website_chat: { x: 1 } }, provider: "chatwoot", assignee_type: "unassigned", assigned_to_user_id: null, lead_id: null, contact_display_name: "Maya", contact_phone: null };
});

describe("markAiFailed (real side)", () => {
  it("records meta.ai_failed {at, reason} and keeps the rest of meta", async () => {
    await realFailureDeps().markAiFailed({ tenantId: "t1", conversationId: "c1", reason: "search_timeout" });
    expect(updates).toHaveLength(1);
    const meta = updates[0].payload.meta as Record<string, unknown>;
    expect(meta.website_chat).toEqual({ x: 1 });
    expect(meta.ai_failed).toMatchObject({ reason: "search_timeout" });
    expect(typeof (meta.ai_failed as { at: string }).at).toBe("string");
  });

  it("does NOT turn the AI off: ai_autonomy is never written, and nothing sets needs_human", async () => {
    await realFailureDeps().markAiFailed({ tenantId: "t1", conversationId: "c1", reason: "empty_answer" });
    expect("ai_autonomy" in updates[0].payload).toBe(false);
    expect("needs_human" in (updates[0].payload.meta as object)).toBe(false);
  });

  it("sends the 'Needs a human' notification worded 'The AI could not answer <who> in time' to each recipient", async () => {
    await realFailureDeps().markAiFailed({ tenantId: "t1", conversationId: "c1", reason: "search_timeout" });
    expect(notify).toHaveBeenCalledTimes(2);
    expect(notify.mock.calls[0][0]).toMatchObject({ tenantId: "t1", userId: "u1", title: "Needs a human", message: "The AI could not answer Maya in time", link: "/inbox?conversation=c1" });
  });

  it("falls back to the phone, then 'a visitor', for who", async () => {
    conversation = { ...conversation, contact_display_name: null, contact_phone: "+977 1" };
    await realFailureDeps().markAiFailed({ tenantId: "t1", conversationId: "c1", reason: "x" });
    expect(notify.mock.calls[0][0].message).toBe("The AI could not answer +977 1 in time");
    notify.mockClear();
    conversation = { ...conversation, contact_phone: null };
    await realFailureDeps().markAiFailed({ tenantId: "t1", conversationId: "c1", reason: "x" });
    expect(notify.mock.calls[0][0].message).toBe("The AI could not answer a visitor in time");
  });

  it("does nothing for a chat that does not exist", async () => {
    conversation = null;
    await realFailureDeps().markAiFailed({ tenantId: "t1", conversationId: "c1", reason: "x" });
    expect(updates).toHaveLength(0);
    expect(notify).not.toHaveBeenCalled();
  });
});
