// EDGEX-280: a website chat becomes a lead on its own once the visitor has given a real name, a country and a way to reach them
// (phone or email). Pure orchestration: the database work is passed in, so the rule is testable without a database.
import { buildLeadFromConversation, isAnonymousVisitorHandle, isContactDetailName, type ConversationForLead, type LeadFieldsFromConversation } from "../lead-from-conversation";
import { splitDestinationItem } from "@/lib/leads/destination-normalize";

export interface AutoLeadConversation extends ConversationForLead {
  id: string;
  lead_id: string | null;
  meta: { contact_email?: unknown; contact_country?: unknown } | null;
}

/** The country the visitor typed ("UK and Australia"), or null. */
export function conversationContactCountry(meta: AutoLeadConversation["meta"]): string | null {
  const raw = meta?.contact_country;
  return typeof raw === "string" && raw.trim() ? raw.trim() : null;
}

/** All three present: a real name (not Chatwoot's generated handle), a country, and a phone or an email. */
export function autoLeadReady(c: AutoLeadConversation): boolean {
  if (c.provider !== "chatwoot" || c.lead_id) return false;
  const name = c.contact_display_name?.trim();
  if (!name || isAnonymousVisitorHandle(name) || isContactDetailName(name)) return false;
  if (!conversationContactCountry(c.meta)) return false;
  const reachable = Boolean(c.contact_phone?.trim()) || Boolean(typeof c.meta?.contact_email === "string" && c.meta.contact_email.trim());
  return reachable;
}

export interface AutoLeadDeps {
  /** A lead this phone/email already belongs to (resolveLeadForContact). */
  findExistingLead: () => Promise<string | null>;
  /** Creates the lead and returns its id. Must be idempotent per conversation: a second call returns the same lead. */
  createLead: (fields: LeadFieldsFromConversation & { countries: string[] }) => Promise<string | null>;
  /** Sets conversations.lead_id only while it is still null; false when another writer got there first. */
  linkConversation: (leadId: string) => Promise<boolean>;
}

/** Links the chat to an existing lead or creates one. Returns the lead id now on the chat, or null when it is not ready or failed. */
export async function ensureWebsiteChatLead(c: AutoLeadConversation, deps: AutoLeadDeps): Promise<string | null> {
  if (!autoLeadReady(c)) return null;
  const existing = await deps.findExistingLead();
  const leadId =
    existing ??
    (await deps.createLead({ ...buildLeadFromConversation(c), countries: splitDestinationItem(conversationContactCountry(c.meta) ?? "") }));
  if (!leadId) return null;
  await deps.linkConversation(leadId); // false = another event linked first; either way the chat has a lead
  return leadId;
}
