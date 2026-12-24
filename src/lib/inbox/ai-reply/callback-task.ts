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
import { NotificationTypes, createNotificationsExcept, getTenantAdminRecipients } from "@/lib/notifications";
import { maskingOn } from "@/lib/inbox/contact-privacy";
import { isContactDetailName } from "@/lib/inbox/lead-from-conversation";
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
    intro(c),
    `Name: ${c.name?.trim() || "not shared yet"}`,
    `WhatsApp / phone: ${c.phone?.trim() || "not shared yet (the chat asked for it)"}`,
    ...(c.email?.trim() ? [`Email: ${c.email.trim()}`] : []),
    `Chat: ${chatLink}`,
  ];
  return lines.join("\n").slice(0, 2000);
}

const intro = (c: CallbackContact) =>
  c.channel === "whatsapp"
    ? "The student asked for a counselor on WhatsApp and nobody accepted the chat in time."
    : "The visitor was told: \"All our counselors are busy right now. We'll call you back.\"";

/** Pure. EDGEX-307, masking on: links only, no phone or email. `c.name` must already be a safe one. */
export function hiddenCallbackTaskDescription(c: CallbackContact, chatLink: string, leadLink: string | null): string {
  return [intro(c), `Name: ${c.name?.trim() || "not shared yet"}`, ...(leadLink ? [`Lead: ${leadLink}`] : []), `Chat: ${chatLink}`].join("\n");
}

/** Pure. Today's date (YYYY-MM-DD) in a time zone. */
export function todayIn(timezone: string, now: number): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(now));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

const appBase = () => (process.env.NEXT_PUBLIC_APP_URL ?? "").trim().replace(/\/+$/, "");

export function chatLinkFor(conversationId: string): string {
  return `${appBase()}/inbox?conversation=${conversationId}`;
}

type Db = Awaited<ReturnType<typeof createServiceClient>>;

/** A name that isn't really a phone number or email, from the chat first. */
const safeName = (...names: (string | null | undefined)[]) => names.find((n) => !!n?.trim() && !isContactDetailName(n)) ?? null;

async function isActiveMember(db: Db, tenantId: string, userId: string): Promise<boolean> {
  const { data } = await db.from("tenant_users").select("suspended_at").eq("tenant_id", tenantId).eq("user_id", userId).maybeSingle();
  return !!data && !(data as { suspended_at: string | null }).suspended_at;
}

/**
 * EDGEX-307: the live lead behind a chat, and who gets its call-back: the assignee, if an active member and the lead has a
 * phone to call. Never owner_id, who may not be allowed to see the number.
 */
async function callbackLead(db: Db, tenantId: string, leadId: string | null) {
  if (!leadId) return null;
  const { data } = await db.from("leads").select("id, assigned_to, first_name, last_name, phone").eq("id", leadId).eq("tenant_id", tenantId).is("deleted_at", null).maybeSingle();
  if (!data) return null;
  const l = data as { id: string; assigned_to: string | null; first_name: string | null; last_name: string | null; phone: string | null };
  const assignee = l.assigned_to && l.phone?.trim() && (await isActiveMember(db, tenantId, l.assigned_to)) ? l.assigned_to : null;
  return { id: l.id, assignee, name: [l.first_name, l.last_name].filter(Boolean).join(" ") || null };
}

function alertFor(tenantId: string, userIds: string[], whatsapp: boolean, message: string, taskId: string) {
  const title = whatsapp ? "Call back a WhatsApp student" : "Call back a website visitor";
  return createNotificationsExcept(null, userIds.map((userId) => ({ tenantId, userId, type: NotificationTypes.TASK_ASSIGNED, title, message, link: `/tasks/${taskId}` })));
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
    const masked = await maskingOn(db, tenantId);
    let leadId: string | null = conv.lead_id;
    let assigneeId: string | null = null;
    let name = conv.contact_display_name;
    let phone = conv.contact_phone;
    let email = typeof meta.contact_email === "string" ? (meta.contact_email as string) : null;
    let hiddenName: string | null = null;
    if (masked) {
      const lead = await callbackLead(db, tenantId, leadId);
      leadId = lead?.id ?? null;
      assigneeId = lead?.assignee ?? null;
      hiddenName = safeName(conv.contact_display_name, lead?.name);
    } else if (leadId) {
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

    const contact: CallbackContact = masked
      ? { name: hiddenName, phone: null, email: null, ...(args.channel && { channel: args.channel }) }
      : { name, phone, email, ...(args.channel && { channel: args.channel }) };
    const chatLink = chatLinkFor(conversationId);
    const { data: task, error } = await db
      .from("tasks")
      .insert({
        tenant_id: tenantId,
        title: callbackTaskTitle(contact),
        description: masked ? hiddenCallbackTaskDescription(contact, chatLink, leadId && `${appBase()}/leads/${leadId}`) : callbackTaskDescription(contact, chatLink),
        source_conversation_id: conversationId,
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
    // Masking on and nobody to give it to: all owners and admins hear about it, or it would be lost.
    const alert = assigneeId ? [assigneeId] : masked ? await getTenantAdminRecipients(db, tenantId) : [];
    if (alert.length) void alertFor(tenantId, alert, args.channel === "whatsapp", callbackTaskTitle(contact), taskId);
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
    // Masking on: the title never holds a number. refreshCallbackTasks() does the updating, once the lead is linked.
    if (await maskingOn(db, tenantId)) return false;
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

/**
 * EDGEX-307, masking on only: brings every open call-back task of this chat up to date with the chat and its lead, and
 * gives a task nobody has to the lead's assignee. A task with an assignee is never moved. Never throws.
 */
export async function refreshCallbackTasks(tenantId: string, conversationId: string, client?: Db): Promise<void> {
  try {
    const db = client ?? (await createServiceClient());
    if (!(await maskingOn(db, tenantId))) return;
    const { data: tasks, error } = await db.from("tasks").select("id").eq("tenant_id", tenantId).eq("source_conversation_id", conversationId).neq("status", "done");
    if (error) throw new Error(error.message);
    if (!tasks?.length) return;

    const { data: chat } = await db.from("conversations").select("lead_id, provider, contact_display_name").eq("id", conversationId).eq("tenant_id", tenantId).maybeSingle();
    if (!chat) return;
    const c = chat as { lead_id: string | null; provider: string | null; contact_display_name: string | null };
    const lead = await callbackLead(db, tenantId, c.lead_id);
    const contact: CallbackContact = { name: safeName(c.contact_display_name, lead?.name), phone: null, email: null, ...(c.provider === "whatsapp" && { channel: "whatsapp" as const }) };
    const title = callbackTaskTitle(contact);
    const description = hiddenCallbackTaskDescription(contact, chatLinkFor(conversationId), lead && `${appBase()}/leads/${lead.id}`);

    for (const { id } of tasks as { id: string }[]) {
      const updated = await db.from("tasks").update({ title, description, lead_id: lead?.id ?? null }).eq("id", id).eq("tenant_id", tenantId).neq("status", "done");
      if (updated.error) throw new Error(updated.error.message);
      if (!lead?.assignee) continue;
      // One conditional update, so two servers can't both assign it or alert twice.
      const { data: won } = await db.from("tasks").update({ assignee_id: lead.assignee }).eq("id", id).eq("tenant_id", tenantId).is("assignee_id", null).neq("status", "done").select("id");
      if (won?.length) await alertFor(tenantId, [lead.assignee], c.provider === "whatsapp", title, id);
    }
  } catch (err) {
    logger.warn({ conversationId, err: err instanceof Error ? err.message : String(err) }, "Could not refresh the callback tasks (non-fatal)");
  }
}

const SWEEP_LIMIT = 50;
const SWEEP_PAGE = 100;

/**
 * The one-minute step for a counselor who is assigned later: open, unassigned call-back tasks whose chat's lead now has an
 * active assignee and a phone. Smart assignment and people set the assignee in many places, so this looks instead. Never throws.
 */
export async function sweepCallbackTasks(client?: Db): Promise<number> {
  let done = 0;
  try {
    const db = client ?? (await createServiceClient());
    const { data: tenants, error } = await db.from("tenants").select("id").eq("inbox_mask_contacts", true);
    if (error) throw new Error(error.message);
    for (const { id: tenantId } of (tenants ?? []) as { id: string }[]) {
      const chats = new Set<string>();
      const active = new Map<string, boolean>();
      // Read on past tasks whose assignee is suspended, so they can't block the rest.
      for (let from = 0; chats.size < SWEEP_LIMIT; from += SWEEP_PAGE) {
        const page = await db
          .from("tasks")
          .select("source_conversation_id, conversations!inner(leads!inner(assigned_to))")
          .eq("tenant_id", tenantId)
          .is("assignee_id", null)
          .neq("status", "done")
          .not("source_conversation_id", "is", null)
          .is("conversations.leads.deleted_at", null)
          .not("conversations.leads.assigned_to", "is", null)
          .not("conversations.leads.phone", "is", null)
          .neq("conversations.leads.phone", "")
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, from + SWEEP_PAGE - 1);
        if (page.error) throw new Error(page.error.message);
        const rows = (page.data ?? []) as unknown as { source_conversation_id: string; conversations: { leads: { assigned_to: string } } }[];
        for (const row of rows) {
          const who = row.conversations.leads.assigned_to;
          if (!active.has(who)) active.set(who, await isActiveMember(db, tenantId, who));
          if (active.get(who) && chats.size < SWEEP_LIMIT) chats.add(row.source_conversation_id);
        }
        if (rows.length < SWEEP_PAGE) break;
      }
      for (const chat of chats) await refreshCallbackTasks(tenantId, chat, db);
      done += chats.size;
    }
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, "inbox: the call-back task sweep failed");
  }
  return done;
}
