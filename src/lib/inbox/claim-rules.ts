// Pure "Accept this chat" rules: no server code, no imports. Safe for BOTH the API routes and the browser screens.
// src/lib/inbox/claim.ts re-exports these and adds the server-only helpers (database, notes, replyLock).

// Three different questions, kept as three rules on purpose. Never answer one with another:
//   isWebsiteChat  is this the website chat? (everything the website's AI replies do)
//   mustAccept     must someone Accept it before anyone can reply? (locks, Accept / Hand over, chat screens)
//   everyoneMaySee may every Inbox user read it, whoever the lead belongs to? (visibility, pop-up, alerts)

export function isWebsiteChat(provider: string | null | undefined): boolean {
  return provider === "chatwoot";
}

/** `acceptRequired` is the WhatsApp channel's switch (inbox_channels.meta.accept_required). The website chat always must. */
export function mustAccept(provider: string | null | undefined, acceptRequired: boolean): boolean {
  return isWebsiteChat(provider) || (provider === "whatsapp" && acceptRequired);
}

/**
 * The switch value of a conversation row that was read with `inbox_channels(accept_required:meta->accept_required)`
 * embedded. A row read without it says off.
 */
export function rowAcceptRequired(row: object): boolean {
  return (row as { inbox_channels?: { accept_required?: unknown } | null }).inbox_channels?.accept_required === true;
}

export function rowMustAccept(row: object): boolean {
  return mustAccept((row as { provider?: string | null }).provider, rowAcceptRequired(row));
}

export interface VisibilityState {
  provider: string | null;
  status: string | null;
  assignee_type: string | null;
  assigned_to_user_id: string | null;
  meta: unknown;
}

function hasNeedsHuman(meta: unknown): boolean {
  return typeof (meta as { needs_human?: { at?: unknown } } | null | undefined)?.needs_human?.at === "string";
}

/** Matches OWNERLESS_FILTER below. */
function isOwnerless(c: Pick<ClaimState, "assignee_type" | "assigned_to_user_id">): boolean {
  return c.assignee_type === "unassigned" || (c.assignee_type === "human" && !c.assigned_to_user_id);
}

/** A WhatsApp chat in which the student asked for a person and nobody has taken it yet. */
export function isWaitingForPerson(c: VisibilityState, acceptRequired: boolean): boolean {
  return c.provider === "whatsapp" && acceptRequired && c.status === "open" && isOwnerless(c) && hasNeedsHuman(c.meta);
}

/**
 * The website chat, or a WhatsApp chat that is waiting for a person. NOT "any chat that must be accepted": that would let
 * every Inbox user read every student's WhatsApp.
 */
export function everyoneMaySee(c: VisibilityState, acceptRequired: boolean): boolean {
  return isWebsiteChat(c.provider) || isWaitingForPerson(c, acceptRequired);
}

export interface ClaimState {
  provider: string | null;
  assignee_type: string | null;
  assigned_to_user_id: string | null;
  /** The WhatsApp channel's switch, read from the database by the caller. Missing = off. */
  accept_required?: boolean;
}

/**
 * The user who owns the conversation, or null when nobody does. A "human" assignee whose user was deleted
 * (assigned_to_user_id set null by the FK) counts as nobody, so that chat can be accepted again instead of
 * being stuck on a person who no longer exists.
 */
export function ownerOf(c: Pick<ClaimState, "assignee_type" | "assigned_to_user_id">): string | null {
  return c.assignee_type === "human" && c.assigned_to_user_id ? c.assigned_to_user_id : null;
}

/** May this user send a reply? Channels that don't need accepting are unchanged: anyone who could reply before still can. */
export function canReply(c: ClaimState, userId: string): boolean {
  if (!mustAccept(c.provider, c.accept_required === true)) return true;
  return ownerOf(c) === userId;
}

/**
 * The PostgREST `.or()` filter for "nobody owns this conversation": unassigned, or a human assignee whose user was
 * deleted (so the chat is not stuck on someone who no longer exists). Matches ownerOf() === null. One string, used by the
 * Accept route (so only an ownerless chat can be accepted) and the waiting-chats list.
 */
export const OWNERLESS_FILTER = "assignee_type.eq.unassigned,and(assignee_type.eq.human,assigned_to_user_id.is.null)";

/**
 * How recent a visitor's unanswered message must be for the chat to POP UP. Older waiting chats stay in the Inbox under
 * "Waiting to accept", but don't ambush everyone. (The day this ships, every old website chat nobody ever "accepted"
 * is technically waiting; without this window all of them would pop up at once.)
 */
export const POPUP_WINDOW_HOURS = 24;
