// DB-backed (same pattern as convert.db.test.ts): EDGEX-307, two servers sweeping at once, and the filters on the embedded lead.
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import { requireLocalDbInCi } from "@/lib/test-support/require-db-in-ci";

const SERVICE_ROLE_KEY =
  "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZS1kZW1vIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImV4cCI6MTk4MzgxMjk5Nn0.EGIM96RAZx35lJzdJsyH-qQwv8Hdp7fsn3W0YpN81IU";
const db = createClient("http://127.0.0.1:54321", SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const alerts = vi.hoisted(() => vi.fn(async (_actor: unknown, _list: { userId: string }[]) => []));
vi.mock("@/lib/notifications", async (orig) => ({ ...(await orig<typeof import("@/lib/notifications")>()), createNotificationsExcept: alerts }));

import { sweepCallbackTasks } from "./ai-reply/callback-task";

let available = false;
let tenantId = "";
let wasMasking: boolean | null = null;
let channelId = "";
let userId = "";
let leadId = "";
let chatId = "";
let taskId = "";

const insert = async (table: string, row: Record<string, unknown>) => {
  const { data, error } = await db.from(table).insert(row).select("id").single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return (data as { id: string }).id;
};

beforeAll(async () => {
  try {
    const pipeline = await db.from("pipelines").select("id, tenant_id").eq("is_default", true).limit(1).single();
    if (pipeline.error) return;
    tenantId = pipeline.data.tenant_id;
    const member = await db.from("tenant_users").select("user_id").eq("tenant_id", tenantId).is("suspended_at", null).limit(1).single();
    if (member.error) return;
    userId = member.data.user_id;
    wasMasking = (await db.from("tenants").select("inbox_mask_contacts").eq("id", tenantId).single()).data!.inbox_mask_contacts;
    await db.from("tenants").update({ inbox_mask_contacts: true }).eq("id", tenantId);
    channelId = await insert("inbox_channels", { tenant_id: tenantId, provider: "whatsapp", external_account_id: `test-sweep-${crypto.randomUUID()}`, display_name: "Sweep test", status: "active" });
    const stage = await db.from("pipeline_stages").select("id").eq("pipeline_id", pipeline.data.id).limit(1).single();
    if (stage.error) return;
    leadId = await insert("leads", { tenant_id: tenantId, pipeline_id: pipeline.data.id, stage_id: stage.data.id, first_name: "Sweep", last_name: "Test", phone: "+977-9800000123", assigned_to: userId });
    chatId = await insert("conversations", { tenant_id: tenantId, channel_id: channelId, provider: "whatsapp", external_contact_id: `test-${crypto.randomUUID()}`, lead_id: leadId });
    taskId = await insert("tasks", { tenant_id: tenantId, title: "Call back a WhatsApp student", status: "todo", source_conversation_id: chatId });
    available = true;
  } catch (err) {
    console.warn("callback-sweep.db.test: local database not available", err);
  }
  requireLocalDbInCi(available, "callback-sweep.db.test");
}, 30_000);

// Runs even when setup failed half-way, so a shared local database is never left with masking on.
afterAll(async () => {
  if (wasMasking === null) return;
  await db.from("tasks").delete().eq("id", taskId);
  await db.from("conversations").delete().eq("id", chatId);
  await db.from("leads").delete().eq("id", leadId);
  await db.from("inbox_channels").delete().eq("id", channelId);
  await db.from("tenants").update({ inbox_mask_contacts: wasMasking }).eq("id", tenantId);
});

describe("sweepCallbackTasks", () => {
  it("two sweeps at once assign the task and alert exactly once", async (ctx) => {
    if (!available) return ctx.skip();
    await Promise.all([sweepCallbackTasks(db as never), sweepCallbackTasks(db as never)]);
    const task = (await db.from("tasks").select("assignee_id, lead_id, title").eq("id", taskId).single()).data!;
    expect(task).toEqual({ assignee_id: userId, lead_id: leadId, title: "Call back Sweep Test (WhatsApp)" });
    expect(alerts.mock.calls.flatMap((c) => c[1])).toHaveLength(1);
  }, 30_000);
});
