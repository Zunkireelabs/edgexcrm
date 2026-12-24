// EDGEX-307: the creation keys only the server may use. A chat lead's key is built from the chat id, which every Inbox user
// has, so no key from outside may look one up or take one first.

import { isWebsiteChat } from "@/lib/inbox/claim-rules";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const SERVER_KEY = new RegExp(`^(?:webchat|inboxchat)-${UUID}(?::${UUID})?$`, "i");

/** One key per chat. `deadLeadId` makes a new one once the lead holding the plain key was deleted (at most 100 characters). */
export function chatLeadKey(provider: string, conversationId: string, deadLeadId?: string): string {
  const key = `${isWebsiteChat(provider) ? "webchat" : "inboxchat"}-${conversationId}`;
  return deadLeadId ? `${key}:${deadLeadId}` : key;
}

/** Why a creation key from outside is refused, or null. A list such as ["webchat-…"] would still match in the lookup. */
export function refusedOutsideKey(key: unknown): string | null {
  if (key === undefined || key === null) return null;
  if (typeof key !== "string") return "idempotency_key must be text";
  return SERVER_KEY.test(key.trim()) ? "This idempotency_key is reserved" : null;
}
