// DB-backed (same pattern as convert.db.test.ts): EDGEX-307, the database's 1,000-row cap can't be shown with a mock.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { requireLocalDbInCi } from "@/lib/test-support/require-db-in-ci";
import { studentContacts } from "./contact-privacy";

const SERVICE_ROLE_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";
const db = createClient("http://127.0.0.1:54321", SERVICE_ROLE_KEY, { auth: { persistSession: false } });

let available = false;
let tenantId = "";
let channelId = "";
let conversationId = "";

async function addMessages(count: number, from: number, text: (i: number) => string) {
  const rows = Array.from({ length: count }, (_, n) => ({
    tenant_id: tenantId,
    conversation_id: conversationId,
    channel_id: channelId,
    direction: "inbound",
    author_type: "customer",
    status: "received",
    content_text: text(from + n),
    created_at: new Date(Date.UTC(2026, 0, 1) + (from + n) * 1000).toISOString(),
  }));
  const { error } = await db.from("messages").insert(rows);
  if (error) throw new Error(error.message);
}

beforeAll(async () => {
  try {
    const pipeline = await db.from("pipelines").select("tenant_id").eq("is_default", true).limit(1).single();
    if (pipeline.error) return;
    tenantId = pipeline.data.tenant_id;
    const channel = await db
      .from("inbox_channels")
      .insert({ tenant_id: tenantId, provider: "whatsapp", external_account_id: `test-privacy-${crypto.randomUUID()}`, display_name: "Privacy test", status: "active" })
      .select("id")
      .single();
    if (channel.error) throw new Error(channel.error.message);
    channelId = channel.data.id;
    const chat = await db
      .from("conversations")
      .insert({ tenant_id: tenantId, channel_id: channelId, provider: "whatsapp", external_contact_id: `test-${crypto.randomUUID()}` })
      .select("id")
      .single();
    if (chat.error) throw new Error(chat.error.message);
    conversationId = chat.data.id;
    available = true;
  } catch (err) {
    console.warn("contact-privacy.db.test: local database not available", err);
  }
  requireLocalDbInCi(available, "contact-privacy.db.test");
}, 30_000);

afterAll(async () => {
  if (!available) return;
  await db.from("conversations").delete().eq("id", conversationId);
  await db.from("inbox_channels").delete().eq("id", channelId);
});

describe("studentContacts", () => {
  it("finds a number in the 1,001st message, and gives up past 5,000", async (ctx) => {
    if (!available) return ctx.skip();
    await addMessages(1001, 0, (i) => (i === 1000 ? "call 9808765432" : "hello"));
    expect(await studentContacts(db, tenantId, conversationId)).toContain("9808765432");
    await addMessages(1000, 1001, () => "hello");
    await addMessages(1000, 2001, () => "hello");
    await addMessages(1000, 3001, () => "hello");
    await addMessages(1000, 4001, () => "hello");
    expect(await studentContacts(db, tenantId, conversationId)).toBeNull();
  }, 60_000);
});
