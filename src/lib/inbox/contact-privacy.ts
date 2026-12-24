// EDGEX-307: the ONE answer to "may this viewer see this chat's full phone and email, and open its files?"
// The tenant setting is off by default. Whenever something can't be read, mask.
import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "@/lib/logger";
import { isOwnerOrAdmin } from "@/lib/roles";
import { ownerOf } from "./claim-rules";
import { findContacts, hasContactDetails, maskAll, maskCut, maskKnown, maskPhone } from "./hidden-values";
import { isContactDetailName } from "./lead-from-conversation";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any>;

export interface PrivacyViewer {
  tenantId: string;
  userId: string;
  role: string;
}

interface ChatOwner {
  assignee_type: string | null;
  assigned_to_user_id: string | null;
}

export async function maskingOn(db: Db, tenantId: string): Promise<boolean> {
  try {
    const { data, error } = await db.from("tenants").select("inbox_mask_contacts").eq("id", tenantId).maybeSingle();
    if (!error && data) return (data as { inbox_mask_contacts?: boolean }).inbox_mask_contacts !== false;
    logger.warn({ err: error?.message, tenantId }, "inbox: masking setting could not be read");
  } catch (err) {
    logger.warn({ err, tenantId }, "inbox: masking setting could not be read");
  }
  return true;
}

/** EDGEX-308. The opposite default to maskingOn: it opens chats, so anything unreadable means no. */
export async function allWhatsappVisible(db: Db, tenantId: string): Promise<boolean> {
  try {
    const { data, error } = await db.from("tenants").select("inbox_all_whatsapp, inbox_mask_contacts").eq("id", tenantId).maybeSingle();
    if (!error) {
      const t = data as { inbox_all_whatsapp?: unknown; inbox_mask_contacts?: unknown } | null;
      return t?.inbox_all_whatsapp === true && t.inbox_mask_contacts === true;
    }
    logger.warn({ err: error.message, tenantId }, "inbox: WhatsApp visibility setting could not be read");
  } catch (err) {
    logger.warn({ err, tenantId }, "inbox: WhatsApp visibility setting could not be read");
  }
  return false;
}

/** `lead` must be the chat's LIVE lead, or null. Lead scope and position don't count: only the assignee. */
export function chatPrivacy(masking: boolean, viewer: PrivacyViewer, chat: ChatOwner, lead: { assigned_to?: string | null } | null | undefined) {
  const fullDetails = !masking || isOwnerOrAdmin(viewer.role) || lead?.assigned_to === viewer.userId;
  return { fullDetails, canOpenFiles: fullDetails || ownerOf(chat) === viewer.userId };
}

export interface PrivacyChat extends ChatOwner {
  lead_id: string | null;
  contact_phone: string | null;
  meta: unknown;
}

/** For one chat's routes. `known` is the student's phone and email on the chat and its lead; null = the lead can't be read. */
export async function loadChatPrivacy(db: Db, viewer: PrivacyViewer, chat: PrivacyChat) {
  // Owners and admins see everything whatever the setting says.
  const masking = !isOwnerOrAdmin(viewer.role) && (await maskingOn(db, viewer.tenantId));
  type Lead = { phone: string | null; email: string | null; assigned_to: string | null };
  let lead: Lead | null = null;
  let unreadable = false;
  if (masking && chat.lead_id) {
    const { data, error } = await db
      .from("leads")
      .select("phone, email, assigned_to")
      .eq("id", chat.lead_id)
      .eq("tenant_id", viewer.tenantId)
      .is("deleted_at", null)
      .maybeSingle();
    if (error) {
      logger.warn({ err: error.message }, "inbox: linked lead could not be read");
      unreadable = true;
    }
    lead = data as Lead | null;
  }
  const known = [chat.contact_phone, (chat.meta as { contact_email?: unknown } | null)?.contact_email, lead?.phone, lead?.email].filter(
    (v): v is string => typeof v === "string" && !!v,
  );
  return { ...chatPrivacy(masking, viewer, chat, lead), known: unreadable ? null : known };
}

const PAGE = 1000; // the database returns at most this many rows, without saying it cut the result
const MAX_PAGES = 5;

/** Every number and email the student typed in this chat. null = too many messages, or a page failed. */
export async function studentContacts(db: Db, tenantId: string, conversationId: string): Promise<string[] | null> {
  const found = new Set<string>();
  for (let page = 0; page < MAX_PAGES; page++) {
    const { data, error } = await db
      .from("messages")
      .select("content_text")
      .eq("tenant_id", tenantId)
      .eq("conversation_id", conversationId)
      .eq("author_type", "customer")
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(page * PAGE, (page + 1) * PAGE - 1);
    if (error || !data) {
      logger.warn({ err: error?.message, conversationId }, "inbox: student messages could not be read");
      return null;
    }
    for (const m of data as { content_text: string | null }[]) for (const v of findContacts(m.content_text ?? "")) found.add(v);
    if (data.length < PAGE) return Array.from(found);
  }
  return null;
}

/** What to hide from the messages of one page, or undefined for a viewer with full details. */
export async function messageHiding(
  db: Db,
  viewer: PrivacyViewer,
  conversationId: string,
  chat: PrivacyChat,
  rows: { author_type?: unknown; content_text?: unknown }[],
): Promise<{ known: string[] | null; files: boolean } | undefined> {
  const privacy = await loadChatPrivacy(db, viewer, chat);
  if (privacy.fullDetails) return undefined;
  let known = privacy.known;
  // Only read the whole chat when a team or AI message still holds a number we don't know yet.
  if (known && rows.some((m) => m.author_type !== "customer" && hasContactDetails(maskKnown(String(m.content_text ?? ""), known!)))) {
    const typed = await studentContacts(db, viewer.tenantId, conversationId);
    known = typed && [...known, ...typed];
  }
  return { known, files: !privacy.canOpenFiles };
}

interface ChatCard {
  lead_id: string | null;
  contact_display_name: string | null;
  contact_phone: string | null;
  last_message_preview: string | null;
}

/** Masks the name, phone and preview of chat cards, in place. Returns the ones this viewer may not see in full. */
export async function maskChatCards<T extends ChatCard>(db: Db, viewer: PrivacyViewer, cards: T[]): Promise<Set<T>> {
  const hidden = new Set<T>();
  if (cards.length === 0 || isOwnerOrAdmin(viewer.role) || !(await maskingOn(db, viewer.tenantId))) return hidden;
  const leadIds = Array.from(new Set(cards.map((c) => c.lead_id).filter((v): v is string => !!v)));
  const assignees = new Map<string, string | null>();
  for (let i = 0; i < leadIds.length; i += 100) {
    const { data, error } = await db.from("leads").select("id, assigned_to").eq("tenant_id", viewer.tenantId).is("deleted_at", null).in("id", leadIds.slice(i, i + 100));
    if (error) logger.warn({ err: error.message }, "inbox: linked leads could not be read");
    for (const l of (data ?? []) as { id: string; assigned_to: string | null }[]) assignees.set(l.id, l.assigned_to);
  }
  for (const card of cards) {
    if (card.lead_id && assignees.get(card.lead_id) === viewer.userId) continue;
    hidden.add(card);
    card.contact_display_name &&= maskAll(card.contact_display_name);
    card.contact_phone &&= maskPhone(card.contact_phone);
    card.last_message_preview &&= maskCut(card.last_message_preview, 200);
  }
  return hidden;
}

const isAlert = (type: string) => type.startsWith("inbox.") || type.startsWith("task.");

/** Alerts are only a preview, so they're masked for everyone, owner included, when they are read. */
export async function maskAlerts<T extends { type: string; title: string; message: string }>(db: Db, tenantId: string, rows: T[]): Promise<T[]> {
  if (!rows.some((r) => isAlert(r.type)) || !(await maskingOn(db, tenantId))) return rows;
  return rows.map((r) => (isAlert(r.type) ? { ...r, title: maskAll(r.title ?? ""), message: maskCut(r.message ?? "", 200) } : r));
}

type LeadName = { first_name: string | null; last_name: string | null };
const joined = (l: LeadName | null | undefined) => [l?.first_name, l?.last_name].filter(Boolean).join(" ");

/** A call-back task's linked lead may be named after its number or email: masked for everyone. */
export async function maskTaskLeadNames<T>(db: () => Db, tenantId: string, tasks: T[]): Promise<T[]> {
  type Task = { source_conversation_id?: string | null; leads?: LeadName | null };
  const named = (t: T) => !!(t as Task).source_conversation_id && isContactDetailName(joined((t as Task).leads));
  if (!tasks.some(named) || !(await maskingOn(db(), tenantId))) return tasks; // the client is only asked for when needed
  return tasks.map((t) => (named(t) ? { ...t, leads: { ...(t as Task).leads, first_name: maskAll(joined((t as Task).leads)), last_name: null } } : t));
}

/** Who a hand-over or assignment alert is about. With masking on, never a phone number or email. */
export async function alertContactName(db: Db, tenantId: string, name: string | null, phone: string | null, fallback: string): Promise<string> {
  if (!(await maskingOn(db, tenantId))) return name || phone || fallback;
  return name && !isContactDetailName(name) ? name : "a contact";
}
