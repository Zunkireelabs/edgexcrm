// DB-backed (same pattern as whatsapp-ai.db.test.ts): the signal table's access rules and triggers (migration 307),
// and no direct access to `messages` for browser logins (migration 309).
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { execFileSync } from "node:child_process";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { requireLocalDbInCi } from "@/lib/test-support/require-db-in-ci";

const API_URL = "http://127.0.0.1:54321";
const DB_URL = "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
const SERVICE_ROLE_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";
const ANON_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6ImFub24iLCJleHAiOjE5ODM4MTI5OTZ9.CRXP1A7WOeoJeXxjNni43kdQwgnWNReilDMblYTn_I0";
const options = { auth: { persistSession: false } };
const db = createClient(API_URL, SERVICE_ROLE_KEY, options);
const sql = (q: string) => execFileSync("psql", [DB_URL, "-v", "ON_ERROR_STOP=1", "-tAq", "-c", q], { encoding: "utf8", stdio: "pipe" }).trim();

type Signal = { changed_at: string; last_message_added_at: string | null; last_customer_message_at: string | null };

let available = false;
let member: SupabaseClient;
let tenantId = "";
let otherTenantId = "";
let userId = "";
const chats: Record<string, { channel: string; id: string }> = {};

async function makeChat(tenant: string) {
  const channel = await db
    .from("inbox_channels")
    .insert({ tenant_id: tenant, provider: "whatsapp", external_account_id: `test-signal-${crypto.randomUUID()}`, display_name: "Signal test", status: "active" })
    .select("id")
    .single();
  if (channel.error) throw new Error(channel.error.message);
  const chat = await db
    .from("conversations")
    .insert({ tenant_id: tenant, channel_id: channel.data.id, provider: "whatsapp", external_contact_id: "9779800000002" })
    .select("id")
    .single();
  if (chat.error) throw new Error(chat.error.message);
  return { channel: channel.data.id as string, id: chat.data.id as string };
}

async function addMessage(tenant: string, over: Record<string, unknown> = {}) {
  const chat = chats[tenant];
  const { data, error } = await db
    .from("messages")
    .insert({ tenant_id: tenant, conversation_id: chat.id, channel_id: chat.channel, direction: "inbound", author_type: "customer", content_text: "Hi", status: "received", ...over })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  return data.id as string;
}

async function signal(tenant: string): Promise<Signal> {
  const { data, error } = await db.from("inbox_chat_signals").select("*").eq("conversation_id", chats[tenant].id).single();
  if (error) throw new Error(error.message);
  return data as Signal;
}

beforeAll(async () => {
  try {
    const { data, error } = await db.from("pipelines").select("tenant_id").limit(1).single();
    if (error || !data) return;
    tenantId = data.tenant_id as string;
    const other = await db.from("tenants").insert({ name: "Signal other", slug: `signal-${crypto.randomUUID()}` }).select("id").single();
    if (other.error) throw new Error(other.error.message);
    otherTenantId = other.data.id as string;
    const email = `signal-${crypto.randomUUID()}@example.test`;
    const password = crypto.randomUUID();
    const user = await db.auth.admin.createUser({ email, password, email_confirm: true });
    if (user.error || !user.data.user) return;
    userId = user.data.user.id;
    const link = await db.from("tenant_users").insert({ tenant_id: tenantId, user_id: userId, role: "viewer" });
    if (link.error) throw new Error(link.error.message);
    member = createClient(API_URL, ANON_KEY, options);
    if ((await member.auth.signInWithPassword({ email, password })).error) return;
    chats[tenantId] = await makeChat(tenantId);
    chats[otherTenantId] = await makeChat(otherTenantId);
    available = true;
  } catch {
    // Local Supabase stack not running.
  }
}, 20000);

beforeAll(() => requireLocalDbInCi(available, "inbox chat signals"));

afterAll(async () => {
  for (const chat of Object.values(chats)) {
    await db.from("messages").delete().eq("channel_id", chat.channel);
    await db.from("conversations").delete().eq("channel_id", chat.channel);
    await db.from("inbox_channels").delete().eq("id", chat.channel);
  }
  if (userId) {
    await db.from("tenant_users").delete().eq("user_id", userId);
    await db.auth.admin.deleteUser(userId);
  }
  if (otherTenantId) await db.from("tenants").delete().eq("id", otherTenantId);
});

describe("inbox_chat_signals on the real database", () => {
  it("an insert sets both times equal; a status change moves only changed_at; internal writes change nothing", async (ctx) => {
    if (!available) return ctx.skip();
    const id = await addMessage(tenantId, { provider_timestamp: "2026-12-20T10:00:00+00:00" });
    const first = await signal(tenantId);
    expect(first.last_message_added_at).toBe(first.changed_at);
    expect(Date.parse(first.last_customer_message_at!)).toBe(Date.parse("2026-12-20T10:00:00Z"));

    await db.from("messages").update({ status: "read" }).eq("id", id);
    const second = await signal(tenantId);
    expect(second.changed_at).not.toBe(first.changed_at);
    expect(second.last_message_added_at).toBe(first.last_message_added_at);
    expect(second.last_customer_message_at).toBe(first.last_customer_message_at);

    const internal = await db.from("messages").update({ inbound_processing_at: new Date().toISOString() }).eq("id", id);
    expect(internal.error).toBeNull();
    expect(await signal(tenantId)).toEqual(second);

    await addMessage(tenantId, { provider_timestamp: "2026-12-19T10:00:00+00:00" });
    expect((await signal(tenantId)).last_customer_message_at).toBe(first.last_customer_message_at);
  });

  it("a member reads their own tenant's signals only, and can't write; anon reads nothing", async (ctx) => {
    if (!available) return ctx.skip();
    await addMessage(tenantId);
    await addMessage(otherTenantId);
    const own = await member.from("inbox_chat_signals").select("conversation_id").in("conversation_id", Object.values(chats).map((c) => c.id));
    expect(own.error).toBeNull();
    expect(own.data).toEqual([{ conversation_id: chats[tenantId].id }]);
    const upd = await member.from("inbox_chat_signals").update({ changed_at: new Date().toISOString() }).eq("conversation_id", chats[tenantId].id);
    expect(upd.error?.code).toBe("42501");
    const del = await member.from("inbox_chat_signals").delete().eq("conversation_id", chats[tenantId].id);
    expect(del.error?.code).toBe("42501");
    const anon = await createClient(API_URL, ANON_KEY, options).from("inbox_chat_signals").select("conversation_id");
    expect(anon.error?.code).toBe("42501");
  });

  it("is in the live feed", (ctx) => {
    if (!available) return ctx.skip();
    expect(sql("SELECT count(*) FROM pg_publication_tables WHERE pubname='supabase_realtime' AND schemaname='public' AND tablename='inbox_chat_signals'")).toBe("1");
  });

  it("a member, admin or owner can't read or write messages directly, and neither can anon", async (ctx) => {
    if (!available) return ctx.skip();
    const id = await addMessage(tenantId);
    const chat = chats[tenantId];
    const read = () => member.from("messages").select("id").eq("id", id);
    expect((await read()).error?.code).toBe("42501");
    const ins = await member.from("messages").insert({ tenant_id: tenantId, conversation_id: chat.id, channel_id: chat.channel, direction: "outbound", author_type: "user", content_text: "x", status: "queued" });
    expect(ins.error?.code).toBe("42501");
    expect((await member.from("messages").update({ content_text: "x" }).eq("id", id)).error?.code).toBe("42501");
    expect((await member.from("messages").delete().eq("id", id)).error?.code).toBe("42501");
    const setRole = async (role: string) => {
      const { error } = await db.from("tenant_users").update({ role }).eq("user_id", userId);
      if (error) throw new Error(error.message);
    };
    try {
      for (const role of ["admin", "owner"]) {
        await setRole(role);
        expect((await read()).error?.code).toBe("42501");
      }
    } finally {
      await setRole("viewer");
    }
    const anon = await createClient(API_URL, ANON_KEY, options).from("messages").select("id");
    expect(anon.error?.code).toBe("42501");
  });

  it("messages is not in the live feed", (ctx) => {
    if (!available) return ctx.skip();
    expect(sql("SELECT count(*) FROM pg_publication_tables WHERE pubname='supabase_realtime' AND schemaname='public' AND tablename='messages'")).toBe("0");
  });

  it("a failing trigger never stops a message being saved", (ctx) => {
    if (!available) return ctx.skip();
    const { id, channel } = chats[tenantId];
    const out = sql(`BEGIN;
      ALTER TABLE public.inbox_chat_signals ADD CONSTRAINT signal_boom CHECK (false) NOT VALID;
      INSERT INTO public.messages (tenant_id, conversation_id, channel_id, direction, author_type, content_text, status)
        VALUES ('${tenantId}', '${id}', '${channel}', 'inbound', 'customer', 'saved anyway', 'received');
      SELECT count(*) FROM public.messages WHERE conversation_id = '${id}' AND content_text = 'saved anyway';
      ROLLBACK;`);
    expect(out).toBe("1");
  });
});
