import type { SupabaseClient } from "@supabase/supabase-js";
import { apiError } from "@/lib/api/response";
import { canSeeNav, isInboxBlockedByBranch, positionPermissionsFromEmbed, resolvePermissions, type BranchInboxRow } from "@/lib/api/permissions";
import type { UserRole } from "@/types/database";
import { logger } from "@/lib/logger";
import { canReply, mustAccept, ownerOf, rowMustAccept, type ClaimState } from "./claim-rules";

// "Accept this chat": ONE person owns a conversation and is the only one who can reply, so a visitor never
// gets two different answers. Everyone else can read it; the owner hands it over, or an admin takes over.
//
// This file is the single place that decides the rules. The routes (claim / handover / messages / draft /
// PATCH) and, later, the screens all ask these functions instead of re-deriving them, so they cannot drift.
//
// The owner lives in the columns every conversation already has (assignee_type + assigned_to_user_id, mig 044),
// so there is no migration.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any>;

export { isWebsiteChat, mustAccept, everyoneMaySee, ownerOf, canReply } from "./claim-rules";
export type { ClaimState } from "./claim-rules";

/** Tidy a person's name for a note: no control characters or angle brackets, trimmed and capped. */
function cleanName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = raw.replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * The first name a website-chat visitor sees on a counselor's reply: the first word of the profile name (never the email),
 * plain text, at most 40 characters. null when there is no profile name or the lookup fails. Never throws.
 */
export async function counselorFirstNameFor(db: Db, userId: string): Promise<string | null> {
  try {
    const { data } = await db.auth.admin.getUserById(userId);
    const meta = data?.user?.user_metadata as Record<string, unknown> | undefined;
    const strip = (v: unknown) => cleanName(typeof v === "string" ? v.replace(/<[^>]*>/g, " ") : v);
    const full = strip(meta?.name) ?? strip(meta?.full_name);
    const first = full?.split(" ")[0]?.slice(0, 40) ?? "";
    return first || null;
  } catch (err) {
    logger.warn({ err }, "claim: could not look up a counselor first name");
    return null;
  }
}

/**
 * A person's name for the grey notes and the "Manish is handling this chat" message: their profile name,
 * else the part of their email before the @, else a neutral fallback. Never throws.
 */
export async function displayNameFor(db: Db, userId: string): Promise<string> {
  try {
    const { data } = await db.auth.admin.getUserById(userId);
    const user = data?.user;
    const meta = user?.user_metadata as Record<string, unknown> | undefined;
    const fromMeta = cleanName(meta?.name) ?? cleanName(meta?.full_name);
    if (fromMeta) return fromMeta;
    const local = user?.email ? cleanName(user.email.split("@")[0]) : null;
    if (local) return local;
  } catch (err) {
    logger.warn({ err }, "claim: could not look up a display name");
  }
  return "a teammate";
}

interface MemberRow {
  user_id?: string;
  role: string;
  branch_id: string | null;
  suspended_at: string | null;
  positions: unknown;
}

const MEMBER_COLS = "user_id, role, branch_id, suspended_at, positions(permissions)";

/** null = couldn't be read. */
async function readBranches(db: Db, tenantId: string): Promise<BranchInboxRow[] | null> {
  const { data, error } = await db.from("branches").select("id, inbox_enabled").eq("tenant_id", tenantId);
  return error ? null : ((data ?? []) as BranchInboxRow[]);
}

/** The one rule: not suspended, and neither their position nor their branch keeps them out of the Inbox. */
function rowCanOpenInbox(row: MemberRow, branches: BranchInboxRow[] | null): boolean {
  if (row.suspended_at) return false;
  const perms = resolvePermissions(
    row.role as UserRole,
    positionPermissionsFromEmbed(row.positions),
    isInboxBlockedByBranch(row.branch_id ?? null, branches),
  );
  return canSeeNav(perms, "/inbox");
}

/**
 * Can this member open the Inbox? "unknown" (null) when the database couldn't be read: callers that would take a chat
 * away from someone must then change nothing. Suspended members and non-members can't.
 */
export async function inboxAccessOf(db: Db, tenantId: string, userId: string): Promise<boolean | null> {
  const [member, branches] = await Promise.all([
    db.from("tenant_users").select(MEMBER_COLS).eq("tenant_id", tenantId).eq("user_id", userId).maybeSingle(),
    readBranches(db, tenantId),
  ]);
  if (member.error) return null;
  if (!member.data) return false;
  const row = member.data as MemberRow;
  if (rowCanOpenInbox(row, branches)) return true;
  // Blocked only because the branches couldn't be read: that is "unknown", not "no".
  return branches === null && rowCanOpenInbox(row, []) ? null : false;
}

/** For "may I give them this chat?": unknown counts as no. */
export async function memberCanOpenInbox(db: Db, tenantId: string, userId: string): Promise<boolean> {
  return (await inboxAccessOf(db, tenantId, userId)) === true;
}

async function readInboxMembers(db: Db, tenantId: string): Promise<{ ids: string[]; complete: boolean }> {
  const [members, branches] = await Promise.all([
    db.from("tenant_users").select(MEMBER_COLS).eq("tenant_id", tenantId),
    readBranches(db, tenantId),
  ]);
  const ids = ((members.data ?? []) as MemberRow[]).filter((r) => rowCanOpenInbox(r, branches)).map((r) => r.user_id as string);
  return { ids, complete: !members.error && branches !== null };
}

/** Everyone in the tenant who can open the Inbox: who gets a "new website chat" alert and who can be handed a chat. */
export async function listInboxMemberIds(db: Db, tenantId: string): Promise<string[]> {
  return (await readInboxMembers(db, tenantId)).ids;
}

/** The same list for decisions about chats people already hold: null when it couldn't be read or is empty. */
export async function knownInboxMemberIds(db: Db, tenantId: string): Promise<string[] | null> {
  const { ids, complete } = await readInboxMembers(db, tenantId);
  return complete && ids.length > 0 ? ids : null;
}

/**
 * EDGEX-306: a chat that must be accepted, held by someone who can't use the Inbox, is shown as unassigned so another
 * member can accept it. Nothing is written here. One member lookup per list, and only when some chat has a handler.
 */
export async function showStuckAsUnassigned<T extends object>(db: Db, tenantId: string, rows: T[]): Promise<T[]> {
  const held = (r: T) => (rowMustAccept(r) ? ownerOf(r as unknown as ClaimState) : null);
  if (!rows.some(held)) return rows;
  const ids = await knownInboxMemberIds(db, tenantId);
  if (!ids) return rows;
  const can = new Set(ids);
  return rows.map((r) => {
    const owner = held(r);
    return owner && !can.has(owner) ? { ...r, assignee_type: "unassigned", assigned_to_user_id: null } : r;
  });
}

/**
 * The "Unassigned" list as a PostgREST `.or()`: nobody has it, or it must be accepted and its handler can't use the Inbox.
 * null = the members couldn't be read, so use the plain filter. It runs in the database so paging stays right.
 */
export async function unassignedChatFilter(db: Db, tenantId: string): Promise<string | null> {
  const ids = await knownInboxMemberIds(db, tenantId);
  if (!ids) return null;
  let channelIds: string[];
  try {
    channelIds = await acceptRequiredChannelIds(db, tenantId);
  } catch (err) {
    logger.warn({ err }, "claim: could not read the accept setting for the unassigned list");
    return null;
  }
  const accept = channelIds.length > 0
    ? `or(provider.eq.chatwoot,and(provider.eq.whatsapp,channel_id.in.(${channelIds.join(",")})))`
    : "provider.eq.chatwoot";
  return `assignee_type.eq.unassigned,and(assignee_type.eq.human,assigned_to_user_id.not.in.(${ids.join(",")}),${accept})`;
}

/**
 * The student wrote to a chat whose handler can't use the Inbox: take the handler off and reopen it, so it can be accepted
 * again. Only for chats that must be accepted. Returns true when it was freed. A failed lookup changes nothing. Never throws.
 */
export async function freeStuckChat(
  db: Db,
  chat: { tenantId: string; conversationId: string; channelId: string; provider: string; handlerId: string },
): Promise<boolean> {
  try {
    if (!mustAccept(chat.provider, await channelAcceptRequired(db, chat.tenantId, chat.provider, chat.channelId))) return false;
    if ((await inboxAccessOf(db, chat.tenantId, chat.handlerId)) !== false) return false;
    const { data, error } = await db
      .from("conversations")
      .update({ assignee_type: "unassigned", assigned_to_user_id: null, status: "open", snoozed_until: null })
      .eq("id", chat.conversationId)
      .eq("tenant_id", chat.tenantId)
      .eq("assignee_type", "human")
      .eq("assigned_to_user_id", chat.handlerId)
      .select("id")
      .maybeSingle();
    if (error || !data) return false;
  } catch (err) {
    logger.warn({ err, conversation_id: chat.conversationId }, "claim: could not check the chat's handler");
    return false;
  }
  await writeSystemNote(db, {
    tenantId: chat.tenantId,
    conversationId: chat.conversationId,
    channelId: chat.channelId,
    userId: null,
    text: "The previous handler can't use the Inbox any more. This chat is free to accept.",
  });
  return true;
}

/** The people a chat can be handed to: Inbox members with a readable name, sorted by name. */
export async function inboxMemberDirectory(db: Db, tenantId: string): Promise<{ user_id: string; name: string }[]> {
  const ids = await listInboxMemberIds(db, tenantId);
  if (ids.length === 0) return [];
  const wanted = new Set(ids);
  const { data } = await db.auth.admin.listUsers({ perPage: 1000 });
  const out: { user_id: string; name: string }[] = [];
  for (const u of data?.users ?? []) {
    if (!wanted.has(u.id)) continue;
    const meta = u.user_metadata as Record<string, unknown> | undefined;
    const name = cleanName(meta?.name) ?? cleanName(meta?.full_name) ?? (u.email ? cleanName(u.email.split("@")[0]) : null) ?? "Teammate";
    out.push({ user_id: u.id, name });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export interface SystemNoteInput {
  tenantId: string;
  conversationId: string;
  channelId: string;
  /** The person the note is about (who accepted / handed over); null if none. */
  userId: string | null;
  text: string;
}

/**
 * Adds a small grey line to the chat ("Manish accepted this chat"). It is written straight into `messages`,
 * NEVER through sendMessage(): sendMessage always calls the channel provider (the visitor would receive it) and
 * rewrites the conversation's last-message preview. A system note is team-only. Non-fatal: the ownership change
 * has already happened, so a failed note is logged, not raised.
 */
export async function writeSystemNote(db: Db, note: SystemNoteInput): Promise<void> {
  const { error } = await db.from("messages").insert({
    tenant_id: note.tenantId,
    conversation_id: note.conversationId,
    channel_id: note.channelId,
    direction: "outbound",
    author_type: "system",
    author_user_id: note.userId,
    content_text: note.text,
    status: "sent",
  });
  if (error) {
    logger.warn({ err: error, conversation_id: note.conversationId }, "claim: failed to write the system note (non-fatal)");
  }
}

/**
 * Used by the two reply routes (messages, draft). Returns null when this user may reply, otherwise a ready-made
 * 403 saying who is handling the chat. Channels that don't need accepting always return null.
 */
export async function replyLock(db: Db, conv: ClaimState, userId: string): Promise<Response | null> {
  if (canReply(conv, userId)) return null;
  const owner = ownerOf(conv);
  if (!owner) {
    return apiError("NOT_CHAT_OWNER", "Nobody is handling this chat yet. Accept it to reply.", 403);
  }
  const name = await displayNameFor(db, owner);
  return apiError("NOT_CHAT_OWNER", `${name} is handling this chat. Ask them to hand it over to reply.`, 403, { owner_id: owner });
}

/**
 * Used by PATCH /conversations/[id] (close, snooze, tag, link a lead...). Read-only for everyone but the owner means
 * read-only: on a website chat only the person handling it, or an owner/admin, may change it. Returns null when allowed,
 * otherwise a ready-made 403. Channels that don't need accepting are unchanged.
 */
export async function chatChangeLock(db: Db, conv: ClaimState, userId: string, isAdmin: boolean): Promise<Response | null> {
  if (!mustAccept(conv.provider, conv.accept_required === true) || isAdmin) return null;
  const owner = ownerOf(conv);
  if (owner === userId) return null;
  if (!owner) {
    return apiError("NOT_CHAT_OWNER", "Accept this chat first to make changes to it.", 403);
  }
  const name = await displayNameFor(db, owner);
  return apiError("NOT_CHAT_OWNER", `${name} is handling this chat, so only they or an admin can change it.`, 403, { owner_id: owner });
}

/**
 * A WhatsApp channel's "must accept" switch, read from the database (never from the browser). Other providers cost no query.
 * Throws when it can't be read, so a lock is never skipped because of a database hiccup.
 */
export async function channelAcceptRequired(db: Db, tenantId: string, provider: string | null, channelId: string | null): Promise<boolean> {
  if (provider !== "whatsapp" || !channelId) return false;
  const { data, error } = await db.from("inbox_channels").select("meta").eq("id", channelId).eq("tenant_id", tenantId).maybeSingle();
  if (error) throw new Error(`Could not read the channel's accept setting: ${error.message}`);
  return (data as { meta?: { accept_required?: unknown } | null } | null)?.meta?.accept_required === true;
}

/** The tenant's WhatsApp channels that have the switch on. */
export async function acceptRequiredChannelIds(db: Db, tenantId: string): Promise<string[]> {
  const { data, error } = await db.from("inbox_channels").select("id, meta").eq("tenant_id", tenantId).eq("provider", "whatsapp");
  if (error) throw new Error(`Could not read the channels' accept setting: ${error.message}`);
  return ((data ?? []) as { id: string; meta?: { accept_required?: unknown } | null }[]).filter((c) => c.meta?.accept_required === true).map((c) => c.id);
}
