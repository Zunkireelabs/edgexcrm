// EDGEX-307: hidden values and another chat's draft are refused before anything is saved, sent or switched off.
import { describe, it, expect, vi, beforeEach } from "vitest";

const send = vi.fn();
const writes: string[] = [];
let draft: { id: string } | null;
const filters: [string, unknown][] = [];

vi.mock("./adapters", () => ({ getAdapter: () => ({ capabilities: { sessionWindowHours: null, requiresTemplateOutsideWindow: false }, sendMessage: send }) }));
vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: async () => ({
    from: (table: string) => {
      const data =
        table === "conversations" ? { id: "conv-1", channel_id: "ch-1", provider: "whatsapp", ai_autonomy: "autonomous" } : table === "inbox_channels" ? { id: "ch-1", meta: {} } : draft;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const b: any = {
        select: () => b,
        eq: (c: string, v: unknown) => (table === "messages" && filters.push([c, v]), b),
        update: () => (writes.push(`update:${table}`), b),
        insert: () => (writes.push(`insert:${table}`), b),
        single: async () => ({ data, error: null }),
        maybeSingle: async () => ({ data, error: null }),
      };
      return b;
    },
  }),
}));

import { sendMessage } from "./send-message";

const human = { type: "human_agent" as const, userId: "u1" };
const base = { tenantId: "t1", conversationId: "conv-1", author: human };

beforeEach(() => {
  send.mockReset();
  writes.length = 0;
  filters.length = 0;
  draft = null;
});

describe("sendMessage guards", () => {
  it.each(["call +977 98•• ••• 001", "mail sa•••@gmail.com", "it's [hidden number]", "[hidden email]"])("refuses %s", async (content) => {
    expect(await sendMessage({ ...base, content })).toMatchObject({ status: "failed", error: "HIDDEN_VALUE" });
    expect(writes).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it("a draft from another chat changes nothing, and leaves the AI on", async () => {
    await expect(sendMessage({ ...base, content: "hello", fromDraftMessageId: "m-other" })).rejects.toThrow("Draft message not found");
    expect(filters).toContainEqual(["conversation_id", "conv-1"]);
    expect(writes).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });
});
