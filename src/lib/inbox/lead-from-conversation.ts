// Builds the lead fields for the Inbox "Convert to lead" button from a conversation.
// Pure and dependency-free so the client component and the tests share one definition.
//
// Website chat (provider 'chatwoot') differs from WhatsApp in two ways this handles:
//  - visitors usually give an EMAIL (kept on conversations.meta.contact_email), not a phone;
//  - an anonymous visitor has a generated handle like "dawn-night-642" instead of a name.
// WhatsApp and other providers keep their previous behaviour: name split + phone only.

export interface ConversationForLead {
  provider: string;
  contact_display_name: string | null;
  contact_phone: string | null;
  meta: { contact_email?: unknown } | null;
}

export interface LeadFieldsFromConversation {
  first_name: string;
  last_name: string | null;
  email?: string;
  phone?: string;
  /** Only set for website chat, so lead reports can tell where the lead came from. */
  intake_source?: string;
  intake_medium?: string;
}

/** Chatwoot's generated handle for a visitor who has not given a name: two words and a number. */
const ANONYMOUS_VISITOR_HANDLE = /^[a-z]+-[a-z]+-\d+$/;

export const ANONYMOUS_VISITOR_FIRST_NAME = "Website visitor";

export function isAnonymousVisitorHandle(name: string | null | undefined): boolean {
  return !!name && ANONYMOUS_VISITOR_HANDLE.test(name.trim());
}

/** The visitor's email as stored by the inbound processor, or null. */
export function conversationContactEmail(meta: ConversationForLead["meta"]): string | null {
  const raw = meta?.contact_email;
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  return email || null;
}

// English or Nepali digits.
const DIGIT = "[0-9\\u0966-\\u096F]";
const PHONE_IN_NAME = new RegExp(`\\+?\\(?${DIGIT}(?:[ .()\\-]*${DIGIT}){7,}`);
const EMAIL_IN_NAME = /[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+/;

/** A chat "name" that is really a phone number or an email address (WhatsApp and website chats have these). */
export function isContactDetailName(name: string | null | undefined): boolean {
  return !!name && (PHONE_IN_NAME.test(name) || EMAIL_IN_NAME.test(name));
}

const NO_NAME_FIRST_NAMES: Record<string, string> = { chatwoot: ANONYMOUS_VISITOR_FIRST_NAME, whatsapp: "WhatsApp student" };

function asciiDigits(s: string): string {
  return s.replace(/[\u0966-\u096F]/g, (d) => String(d.charCodeAt(0) - 0x0966));
}

export function buildLeadFromConversation(conversation: ConversationForLead): LeadFieldsFromConversation {
  const isWebChat = conversation.provider === "chatwoot";
  const displayName = conversation.contact_display_name?.trim() || null;

  let firstName: string;
  let lastName: string | null;

  // Never copy a phone or email into the lead's name: names are shown where contact details are not.
  const contactName = isContactDetailName(displayName) ? displayName : null;

  if (contactName) {
    firstName = NO_NAME_FIRST_NAMES[conversation.provider] ?? "Unknown";
    lastName = null;
  } else if (isWebChat && isAnonymousVisitorHandle(displayName)) {
    // Keep the handle as the last name: it stays unique and traceable to the Chatwoot visitor.
    firstName = ANONYMOUS_VISITOR_FIRST_NAME;
    lastName = displayName;
  } else {
    const nameParts = displayName ? displayName.split(" ") : ["Unknown"];
    firstName = nameParts[0] || "Unknown";
    lastName = nameParts.slice(1).join(" ") || null;
  }

  const fields: LeadFieldsFromConversation = { first_name: firstName, last_name: lastName };

  const phone = conversation.contact_phone?.trim();
  if (phone) fields.phone = phone;

  // The number or email in the name is kept in its own field when the chat has none there.
  const namedPhone = contactName?.match(PHONE_IN_NAME)?.[0];
  if (!fields.phone && namedPhone) fields.phone = asciiDigits(namedPhone).trim();
  const email = (isWebChat ? conversationContactEmail(conversation.meta) : null) ?? contactName?.match(EMAIL_IN_NAME)?.[0].toLowerCase();
  if (email) fields.email = email;

  if (isWebChat) {
    fields.intake_source = "website";
    fields.intake_medium = "chat";
  }

  return fields;
}
