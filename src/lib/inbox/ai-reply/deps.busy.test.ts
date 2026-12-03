// The "busy, we'll call you back" message is the AI talking around the visitor's question, not answering it: for "who spoke last", the
// question and the "is there something newer?" check it counts like a system note, so the AI still answers what the visitor wrote.

import { describe, it, expect, vi } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
const { createServiceClient } = vi.hoisted(() => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient }));
vi.mock("@/lib/notifications", () => ({ NotificationTypes: {}, upsertThreadNotification: vi.fn() }));
vi.mock("@/lib/inbox/inbound-recipients", () => ({ resolveInboundRecipients: vi.fn() }));
vi.mock("@/lib/inbox/send-message", () => ({ sendMessage: vi.fn() }));
vi.mock("./search-client", () => ({ askSearch: vi.fn() }));

import { realAiReplyDeps } from "./deps";
import { buildQuestion } from "./question";

type Row = { id: string; author_type: string; content_text: string | null; created_at: string; attachments: unknown[]; ai_metadata: { kind?: string } | null };
const T = (n: number) => new Date(Date.UTC(2026, 11, 2, 10, 0, n)).toISOString();
// newest first, like the query returns them
const messages: Row[] = [
  { id: "m4", author_type: "ai_agent", content_text: "All our counselors are busy right now.", created_at: T(40), attachments: [], ai_metadata: { kind: "busy" } },
  { id: "m3", author_type: "customer", content_text: "Hello? Is anyone there?", created_at: T(30), attachments: [], ai_metadata: null },
  { id: "m2", author_type: "ai_agent", content_text: "Passed to counselors", created_at: T(20), attachments: [], ai_metadata: { kind: "handoff" } },
  { id: "m1", author_type: "customer", content_text: "Can I talk to someone?", created_at: T(10), attachments: [], ai_metadata: null },
];

function fakeDb() {
  const from = (table: string) => {
    const b: Record<string, unknown> = {};
    for (const m of ["select", "eq", "order", "limit", "or"]) b[m] = () => b;
    const data =
      table === "conversations" ? { channel_id: "ch1", provider: "chatwoot", status: "open", ai_autonomy: "autonomous", assignee_type: "unassigned", assigned_to_user_id: null, lead_id: "L1", contact_display_name: "Sneha", contact_phone: "+9779800000000", meta: {} }
      : table === "inbox_channels" ? { meta: {} }
      : table === "tenants" ? { ai_enabled: true, industry_id: "education_consultancy" }
      : null;
    b.maybeSingle = async () => ({ data, error: null });
    b.then = (resolve: (v: unknown) => void) => resolve({ data: table === "messages" ? messages : [], error: null });
    return b;
  };
  return { from };
}

describe("a busy message does not count as an answer", () => {
  it("loadState: the visitor is still 'last', the newest real message is theirs, and the question is what they wrote", async () => {
    createServiceClient.mockResolvedValue(fakeDb());
    const state = (await realAiReplyDeps().loadState("t1", "c1"))!;
    expect(state.lastAuthorType).toBe("customer");
    expect(state.lastMessageId).toBe("m3");
    expect(buildQuestion(state.lines, undefined, Date.parse(T(50)))).toBe("Hello? Is anyone there?");
  });
  it("loadState also carries what EdgeX knows about the visitor (lead, name, phone) for the busy message and the callback task", async () => {
    createServiceClient.mockResolvedValue(fakeDb());
    const state = (await realAiReplyDeps().loadState("t1", "c1"))!;
    expect(state.conversation).toMatchObject({ lead_id: "L1", contact_display_name: "Sneha", contact_phone: "+9779800000000" });
  });
  it("latestMessageId skips the busy message too, so an answer built from the visitor's message is not dropped as 'stale'", async () => {
    createServiceClient.mockResolvedValue(fakeDb());
    expect(await realAiReplyDeps().latestMessageId("t1", "c1")).toBe("m3");
  });
  it("a normal AI answer (not busy) still counts as a reply", async () => {
    const answered: Row[] = [{ id: "m5", author_type: "ai_agent", content_text: "Here you go", created_at: T(50), attachments: [], ai_metadata: { kind: "answer" } }, ...messages];
    messages.splice(0, messages.length, ...answered);
    createServiceClient.mockResolvedValue(fakeDb());
    const state = (await realAiReplyDeps().loadState("t1", "c1"))!;
    expect(state.lastAuthorType).toBe("ai_agent");
    expect(await realAiReplyDeps().latestMessageId("t1", "c1")).toBe("m5");
  });
});
