// The callback task: when a hand-off has had no answer from a person for HANDOFF_AI_RESUME_MS, the visitor is told "we'll call you
// back" (messages.ts, kind "busy") and the counselors get ONE task to do it.
//
//   - title "Call back <name or phone> (website chat)", priority high, due today (in the channel's office-hours time zone), a description
//     with the chat link and whatever contact details are known;
//   - lead_id = the chat's lead if it has one; the assignee = that lead's owner if there is one, else nobody;
//   - a system action: audit-log entry with no user, and the usual task.created event;
//   - idempotent per hand-off through conversations.meta.callback_task_id;
//   - when the phone number arrives later, the description is updated (updateCallbackTaskContact);
//   - never throws: a failure is logged and the chat carries on (the "Needs a human" notification already went out).
//
// The text builders are pure and unit-tested; the database side takes the service client the same way the other ai-reply deps do.

import { createServiceClient } from "@/lib/supabase/server";
import { createAuditLog, emitEvent } from "@/lib/api/audit";
import { NotificationTypes, createNotificationsExcept } from "@/lib/notifications";
import { logger } from "@/lib/logger";
import { readOfficeHours } from "./office-hours";

export const CALLBACK_TASK_META_KEY = "callback_task_id";

export interface CallbackContact {
  name: string | null;
  phone: string | null;
  email: string | null;
  /** Which chat the call-back is for. Missing = the website chat. */
  channel?: "whatsapp";
}

/** Pure. "Call back Sneha (website chat)", else the phone, else "a website visitor". */
export function callbackTaskTitle(c: CallbackContact): string {
  const wa = c.channel === "whatsapp";
  const who = c.name?.trim() || c.phone?.trim() || (wa ? "a WhatsApp student" : "a website visitor");
  return `Call back ${who} (${wa ? "WhatsApp" : "website chat"})`.slice(0, 255);
}

/** Pure. What the counselor needs: who, how to reach them, and the chat to open. */
export function callbackTaskDescription(c: CallbackContact, chatLink: string): string {
  const lines = [
    c.channel === "whatsapp"
      ? "The student asked for a counselor on WhatsApp and nobody accepted the chat in time."
      : "The visitor was told: \"All our counselors are busy right now. We'll call you back.\"",
    `Name: ${c.name?.trim() || "not shared yet"}`,
    `WhatsApp / phone: ${c.phone?.trim() || "not shared yet (the chat asked for it)"}`,
    ...(c.email?.trim() ? [`Email: ${c.email.trim()}`] : []),
    `Chat: ${chatLink}`,
  ];
  return lines.join("\n").slice(0, 2000);
}

/** Pure. Today's date (YYYY-MM-DD) in a time zone. */
export function todayIn(timezone: string, now: number): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(now));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function chatLinkFor(conversationId: string): string {
  const base = (process.env.NEXT_PUBLIC_APP_URL ?? "").trim().replace(/\/+$/, "");
  return `${base}/inbox?conversation=${conversationId}`;
}

export interface CallbackTaskArgs {
  tenantId: string;
  conversationId: string;
  channelMeta: unknown;
  now: number;
  channel?: "whatsapp";
}

export type CallbackTaskResult =
  | { status: "created"; taskId: string; assigneeId: string | null }
  | { status: "exists"; taskId: string }
  | { status: "failed" };

type Meta = Record<string, unknown>;

interface ConvRow {
  lead_id: string | null;
  contact_display_name: string | null;
  contact_phone: string | null;
  meta: Meta | null;
}

/** Create the one callback task for this chat. Never throws. */
export async function createCallbackTask(args: CallbackTaskArgs): Promise<CallbackTaskResult> {
  const { tenantId, conversationId } = args;
  try {
    const db = await createServiceClient();
    const { data } = await db
      .from("conversations")
      .select("lead_id, contact_display_name, contact_phone, meta")
      .eq("id", conversationId)
      .eq("tenant_id", tenantId)
      .maybeSingle();
    if (!data) return { status: "failed" };
    const conv = data as ConvRow;
    const meta = conv.meta ?? {};
    const existing = meta[CALLBACK_TASK_META_KEY];
    if (typeof existing === "string" && existing) return { status: "exists", taskId: existing };

    // The lead gives the best name and the owner. A lead that is gone or from another tenant is ignored (tenant filter).
    let leadId: string | null = conv.lead_id;
    let assigneeId: string | null = null;
    let name = conv.contact_display_name;
    let phone = conv.contact_phone;
    let email = typeof meta.contact_email === "string" ? (meta.contact_email as string) : null;
    if (leadId) {
      const { data: lead } = await db
        .from("leads")
        .select("id, owner_id, assigned_to, first_name, last_name, phone, email")
        .eq("id", leadId)
        .eq("tenant_id", tenantId)
        .maybeSingle();
      if (lead) {
        const l = lead as { owner_id: string | null; assigned_to: string | null; first_name: string | null; last_name: string | null; phone: string | null; email: string | null };
        assigneeId = l.owner_id ?? l.assigned_to ?? null;
        name = name || [l.first_name, l.last_name].filter(Boolean).join(" ") || null;
        phone = phone || l.phone;
        email = email || l.email;
      } else {
        leadId = null;
      }
    }

    const contact: CallbackContact = { name, phone, email, ...(args.channel && { channel: args.channel }) };
    const { data: task, error } = await db
      .from("tasks")
      .insert({
        tenant_id: tenantId,
        title: callbackTaskTitle(contact),
        description: callbackTaskDescription(contact, chatLinkFor(conversationId)),
        priority: "high",
        due_date: todayIn(readOfficeHours(args.channelMeta).timezone, args.now),
        lead_id: leadId,
        deal_id: null,
        project_id: null,
        status: "todo",
        assignee_id: assigneeId,
        assigned_by_id: null,
        is_billable: false,
        position: 0,
      })
      .select("id")
      .single();
    if (error || !task) throw new Error(error?.message ?? "no task returned");
    const taskId = (task as { id: string }).id;

    // Remember it first, so a second call (a restart, the sweeper and a message at the same time) finds it.
    await db.from("conversations").update({ meta: { ...meta, [CALLBACK_TASK_META_KEY]: taskId } }).eq("id", conversationId).eq("tenant_id", tenantId);

    await Promise.all([
      emitEvent({ tenantId, type: "task.created", entityType: "task", entityId: taskId, payload: { source: args.channel === "whatsapp" ? "whatsapp_callback" : "website_chat_callback", conversation_id: conversationId } }),
      // A system action: no user.
      createAuditLog({ tenantId, userId: null, action: "task.created", entityType: "task", entityId: taskId, changes: { source: { old: null, new: args.channel === "whatsapp" ? "whatsapp_callback" : "website_chat_callback" }, conversation_id: { old: null, new: conversationId }, assignee_id: { old: null, new: assigneeId } } }),
    ]);
    if (assigneeId) {
      void createNotificationsExcept(null, [
        { tenantId, userId: assigneeId, type: NotificationTypes.TASK_ASSIGNED, title: args.channel === "whatsapp" ? "Call back a WhatsApp student" : "Call back a website visitor", message: callbackTaskTitle(contact), link: `/tasks/${taskId}` },
      ]);
    }
    return { status: "created", taskId, assigneeId };
  } catch (err) {
    logger.warn({ conversationId, err: err instanceof Error ? err.message : String(err) }, "Could not create the callback task (the chat carries on)");
    return { status: "failed" };
  }
}

/** The visitor's contact details changed (a phone number arrived): refresh the task's title and description. Never throws. */
export async function updateCallbackTaskContact(tenantId: string, conversationId: string, contact: CallbackContact): Promise<boolean> {
  try {
    const db = await createServiceClient();
    const { data } = await db.from("conversations").select("meta, provider").eq("id", conversationId).eq("tenant_id", tenantId).maybeSingle();
    if ((data as { provider?: string } | null)?.provider === "whatsapp") contact = { ...contact, channel: "whatsapp" };
    const taskId = (data as { meta: Meta | null } | null)?.meta?.[CALLBACK_TASK_META_KEY];
    if (typeof taskId !== "string" || !taskId) return false;
    const { error } = await db
      .from("tasks")
      .update({ title: callbackTaskTitle(contact), description: callbackTaskDescription(contact, chatLinkFor(conversationId)) })
      .eq("id", taskId)
      .eq("tenant_id", tenantId)
      .neq("status", "done");
    if (error) throw new Error(error.message);
    return true;
  } catch (err) {
    logger.warn({ conversationId, err: err instanceof Error ? err.message : String(err) }, "Could not update the callback task (non-fatal)");
    return false;
  }
}
