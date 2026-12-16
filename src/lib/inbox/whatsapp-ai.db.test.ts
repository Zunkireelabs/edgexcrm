// DB-backed, CI only (same pattern as process-inbound.test.ts). The last check before an AI answer is one PostgREST update with
// two .or() groups and JSON-path filters: if the real database reads it differently from the in-memory fake, the AI either
// never sends or sends twice. These call the same exported functions the run uses.
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { requireLocalDbInCi } from "@/lib/test-support/require-db-in-ci";
import { aiMessages, claimForReply } from "./whatsapp-ai";

const API_URL = "http://127.0.0.1:54321";
const SERVICE_ROLE_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";
const db = createClient(API_URL, SERVICE_ROLE_KEY, { auth: { persistSession: false } });

let available = false;
let tenantId = "";
let channelId = "";
let conversationId = "";
let userId = "";

beforeAll(async () => {
  try {
    const { data, error } = await db.from("pipelines").select("tenant_id").limit(1).single();
    if (error || !data) return;
    tenantId = (data as { tenant_id: string }).tenant_id;
    const channel = await db
      .from("inbox_channels")
      .insert({ tenant_id: tenantId, provider: "whatsapp", external_account_id: `test-ai-${crypto.randomUUID()}`, display_name: "AI claim test", status: "active" })
      .select("id")
      .single();
    if (channel.error || !channel.data) return;
    channelId = (channel.data as { id: string }).id;
    const chat = await db
      .from("conversations")
      .insert({ tenant_id: tenantId, channel_id: channelId, provider: "whatsapp", external_contact_id: "9779800000001" })
      .select("id")
      .single();
    if (chat.error || !chat.data) return;
    conversationId = (chat.data as { id: string }).id;
    const user = await db.auth.admin.createUser({ email: `wa-ai-claim-${crypto.randomUUID()}@example.test`, email_confirm: true });
    if (user.error || !user.data.user) return;
    userId = user.data.user.id;
    available = true;
  } catch {
    // Local Supabase stack not running.
  }
}, 15000);

beforeAll(() => requireLocalDbInCi(available, "whatsapp ai last check on real PostgREST"));

afterAll(async () => {
  if (channelId) {
    await db.from("messages").delete().eq("channel_id", channelId);
    await db.from("conversations").delete().eq("channel_id", channelId);
    await db.from("inbox_channels").delete().eq("id", channelId);
  }
  if (userId) await db.auth.admin.deleteUser(userId);
});

const M1 = "11111111-1111-4111-8111-111111111111";
const M2 = "22222222-2222-4222-8222-222222222222";

describe("claimForReply on the real database", () => {
  beforeEach(async () => {
    if (!available) return;
    const { error } = await db
      .from("conversations")
      .update({ status: "open", ai_autonomy: "autonomous", assignee_type: "unassigned", assigned_to_user_id: null, meta: {} })
      .eq("id", conversationId);
    if (error) throw new Error(error.message);
  });

  const cases: [string, () => Record<string, unknown>, boolean][] = [
    ["a free chat with no claim", () => ({}), true],
    ["meta with other keys but not ours", () => ({ meta: { wa_bsuid: "NP.1" } }), true],
    ["the same message already claimed", () => ({ meta: { wa_ai_reply_to: M2 } }), false],
    ["an older message claimed", () => ({ meta: { wa_ai_reply_to: M1 } }), true],
    ["a counselor owns it", () => ({ assignee_type: "human", assigned_to_user_id: userId }), false],
    ["assigned to a person who no longer exists", () => ({ assignee_type: "human", assigned_to_user_id: null }), true],
    ["waiting for a person", () => ({ meta: { needs_human: { at: new Date().toISOString() } } }), false],
    ["the AI is off", () => ({ ai_autonomy: "off" }), false],
    ["the chat is closed", () => ({ status: "closed" }), false],
  ];

  for (const [name, patch, gets] of cases) {
    it(`${name}: ${gets ? "a row" : "no row"}`, async (ctx) => {
      if (!available) { ctx.skip(); return; }
      const state = patch();
      const { error } = await db.from("conversations").update({ status: "open", ...state }).eq("id", conversationId);
      expect(error).toBeNull();
      const meta = (state.meta ?? {}) as Record<string, unknown>;
      expect(await claimForReply(db, { tenantId, conversationId, messageId: M2, meta })).toBe(gets);
    });
  }

  it("a second claim for the same message gets no row", async (ctx) => {
    if (!available) { ctx.skip(); return; }
    expect(await claimForReply(db, { tenantId, conversationId, messageId: M2, meta: {} })).toBe(true);
    expect(await claimForReply(db, { tenantId, conversationId, messageId: M2, meta: {} })).toBe(false);
  });

  it("ai_metadata->>source finds this chat's AI answers and nothing else", async (ctx) => {
    if (!available) { ctx.skip(); return; }
    const row = { tenant_id: tenantId, conversation_id: conversationId, channel_id: channelId, direction: "outbound", author_type: "ai_agent", status: "sent" };
    const { error } = await db.from("messages").insert([
      { ...row, content_text: "answer", ai_metadata: { source: "whatsapp_ai", reply_to: M1 } },
      { ...row, content_text: "confirmation", ai_metadata: { source: "opt_out" } },
      { ...row, content_text: "no metadata", ai_metadata: null },
    ]);
    expect(error).toBeNull();
    const found = await aiMessages(db, { tenantId, conversationId }, 0);
    expect(found?.map((m) => (m.ai_metadata as { reply_to?: string }).reply_to)).toEqual([M1]);
  });
});
