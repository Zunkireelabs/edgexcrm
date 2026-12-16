// AI replies in the website chat: the settings an admin can change, the fixed values, and the on/off checks.
// Pure functions (no network, no database). Stored on the channel row at inbox_channels.meta.website_chat_ai, a
// separate key from the widget settings (meta.website_chat) so the two never touch each other.

import { parseOfficeHours, type OfficeHours } from "./office-hours";

/** How long a chat must be quiet before the AI answers, so a burst such as "Study in the UK" / "Ok" / "Fast" gets ONE answer. */
export const AI_REPLY_DEBOUNCE_MS = 2_000;

/** An inbound event gets this many quick tries (about one a minute, by the sweeper); after them only the 15-minute job tries it. */
export const QUICK_INBOUND_ATTEMPTS = 10;

/** The only industry that gets AI replies (the Admizz website chat). */
export const AI_REPLY_INDUSTRY = "education_consultancy";

/** zunkiree-search rejects a question longer than this. */
export const MAX_QUESTION_CHARS = 500;

/**
 * The longest a plain-text (retry) ask may take. The retry runs ONLY after the rich ask failed fast (HTTP error, connection error,
 * bad stream), never after a timeout: after a timeout the same slow search would just time out again.
 *
 * Worst case for the visitor: quiet period (2 s) + rich search (SEARCH_RICH_TIMEOUT_MS, default 12 s) + ~5 s for Chatwoot and sending
 * + the widget's poll, about 25 s, well under the widget's 45 s typing-dots cap (chat-widget.js TYPING_MAX_MS). If the ask fails or
 * times out the visitor still gets a reply (AI_FAILED_MESSAGE, see failure.ts), never silence.
 */
export const SEARCH_TIMEOUT_MS = 4_000;

/**
 * How long the ONE rich ask (cards + text) may take. Measured on stage the full search path (embeddings, vector search, rerank, model)
 * takes 8-9 s, so 6 s could never win. Override per environment with SEARCH_RICH_TIMEOUT_MS, 1-60 s (see richSearchTimeoutMs).
 */
export const SEARCH_RICH_TIMEOUT_MS = 12_000;

/** Only the visitor's lines from this recent window go into the question (the newest line is always kept). */
export const QUESTION_MAX_AGE_MS = 10 * 60_000;
/** ...and at most this many lines: unanswered old messages must not pile up into one long question. */
export const QUESTION_MAX_LINES = 3;

/**
 * Sent ONCE PER VISITOR TURN when the AI was on but could not answer (the search failed or was too slow, the answer was empty, or
 * sending it failed). Not the holding message: that one stays once per chat and is for AI-off. The AI stays on for the next message.
 */
export const AI_FAILED_MESSAGE = "Sorry for the wait. A counselor will reply here shortly.";

/** conversations.meta.ai_failed = { at, reason }: the AI could not answer this chat's latest message (no new column). */
export const AI_FAILED_META_KEY = "ai_failed";

/** What the visitor is told when the AI hands the chat to the team. One constant so the team can change the wording later. */
export const HANDOFF_MESSAGE = "I've passed your question to our counselors. One will reply here soon.";

/**
 * What a visitor to the Admizz website chat is told while AI replies are OFF, so they are not left in silence. Sent once per
 * chat (see holding.ts). One constant so the team can change the wording later.
 */
export const HOLDING_MESSAGE = "Thanks! A counselor will reply here as soon as possible.";

/** After a hand-off with no counselor reply, the AI answers again once this long has passed (Sadin's decision, 2026-12-02: option B; shortened from 10 to 2 minutes the same day at the client's request). */
export const HANDOFF_AI_RESUME_MS = 2 * 60_000;

/** Sent when a visitor writes again after a hand-off and no counselor has replied yet (less than HANDOFF_AI_RESUME_MS ago). */
export const HANDOFF_WAIT_MESSAGE = "A counselor has your chat and will reply soon.";
/** conversations.meta.handoff_wait_sent_at: the last time that message went out (at most one per HANDOFF_AI_RESUME_MS). */
export const HANDOFF_WAIT_META_KEY = "handoff_wait_sent_at";

/**
 * Sent ONCE PER HAND-OFF when no person has answered after HANDOFF_AI_RESUME_MS (when the visitor writes again, or by itself via the
 * sweeper). The AI keeps answering after it. A callback task is created at the same moment (callback-task.ts).
 */
export const HANDOFF_BUSY_MESSAGE = "All our counselors are busy right now. We'll call you back, so please keep your phone ready.";

/** The first AI answer after the AI resumes starts with this line (once per resume). */
export const AI_RESUME_LINE = "While you wait for a counselor, here's what I can tell you:";
/** conversations.meta.ai_resumed_at: when the AI resumed after a hand-off. meta.ai_resume_line_sent_at: when the line above went out. */
export const AI_RESUMED_META_KEY = "ai_resumed_at";
export const AI_RESUME_LINE_META_KEY = "ai_resume_line_sent_at";

/** A visitor sent a file or photo with no words: nothing for the AI to answer, but they get a reply and the team is told. */
export const ATTACHMENT_ACK_MESSAGE = "Got your file! A counselor will take a look.";
/** conversations.meta.attachment_ack_at: when it last went out. A burst of photos gets one reply (see ATTACHMENT_ACK_MIN_GAP_MS). */
export const ATTACHMENT_ACK_META_KEY = "attachment_ack_at";
export const ATTACHMENT_ACK_MIN_GAP_MS = 60_000;

/** Where the once-per-chat marker lives: conversations.meta.holding_sent_at (no new column). */
export const HOLDING_META_KEY = "holding_sent_at";

export type NeedsHumanReason = "out_of_knowledge" | "asked_for_person";

/** What is stored on the conversation (conversations.meta.needs_human) when the AI hands over. */
export interface NeedsHuman {
  at: string;
  reason: NeedsHumanReason;
}

export interface AiReplyConfig {
  enabled: boolean;
  /** The zunkiree-search site id of this tenant's education chatbot. */
  siteId: string;
}

export const DEFAULT_AI_REPLY_CONFIG: AiReplyConfig = { enabled: false, siteId: "" };

const SITE_ID_PATTERN = /^[A-Za-z0-9._-]{1,100}$/;

/** What an inbox channel's meta says about AI replies; anything missing or odd means "off". */
export function readAiReplyConfig(meta: unknown): AiReplyConfig {
  const raw = (meta as { website_chat_ai?: { enabled?: unknown; siteId?: unknown } } | null | undefined)?.website_chat_ai;
  const siteId = typeof raw?.siteId === "string" ? raw.siteId.trim() : "";
  return { enabled: raw?.enabled === true && SITE_ID_PATTERN.test(siteId), siteId: SITE_ID_PATTERN.test(siteId) ? siteId : "" };
}

export type ParsedAiReplyInput =
  | { ok: true; value: AiReplyConfig & { officeHours?: OfficeHours } }
  | { ok: false; errors: Record<string, string[]> };

/** Validate what the settings screen sends. Turning AI on needs a site id. */
export function parseAiReplyInput(body: unknown): ParsedAiReplyInput {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, errors: { body: ["Request body must be a JSON object"] } };
  const { enabled, siteId, officeHours } = body as { enabled?: unknown; siteId?: unknown; officeHours?: unknown };
  const errors: Record<string, string[]> = {};
  if (typeof enabled !== "boolean") errors.enabled = ["Must be true or false"];
  const id = typeof siteId === "string" ? siteId.trim() : "";
  if (siteId !== undefined && typeof siteId !== "string") errors.siteId = ["Must be text"];
  else if (id && !SITE_ID_PATTERN.test(id)) errors.siteId = ["Use letters, numbers, dots, dashes or underscores only"];
  else if (enabled === true && !id) errors.siteId = ["Enter the Admizz AI site ID to turn AI replies on"];
  let hours: OfficeHours | undefined;
  if (officeHours !== undefined) {
    const parsedHours = parseOfficeHours(officeHours);
    if (parsedHours.ok) hours = parsedHours.value;
    else errors.officeHours = parsedHours.errors;
  }
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, value: { enabled: enabled as boolean, siteId: id, ...(hours ? { officeHours: hours } : {}) } };
}

/** The server settings AI replies need. All three, or the feature is off. */
export function aiReplyEnv(env: Record<string, string | undefined> = process.env): { url: string; key: string } | null {
  if (env.INBOX_AI_REPLY_ENABLED !== "true") return null;
  const url = env.ZUNKIREE_SEARCH_URL?.trim().replace(/\/+$/, "");
  const key = env.ZUNKIREE_SEARCH_KEY?.trim();
  return url && key ? { url, key } : null;
}

/** Rich answers (cards and buttons in the widget) are OFF unless INBOX_AI_REPLY_RICH is exactly "true". This is the rollback switch. */
export function aiReplyRichEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.INBOX_AI_REPLY_RICH === "true";
}

/** The rich-ask time limit: SEARCH_RICH_TIMEOUT_MS from the environment when it is a sensible number, else the default. */
export function richSearchTimeoutMs(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.SEARCH_RICH_TIMEOUT_MS);
  return Number.isInteger(n) && n >= 1_000 && n <= 60_000 ? n : SEARCH_RICH_TIMEOUT_MS;
}

/** Is the feature switched on for the whole server (used by the settings screen to show or hide the switch)? */
export function aiReplyServerEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return aiReplyEnv(env) !== null;
}

/** The needs-human flag stored on a conversation's meta, or null. */
export function readNeedsHuman(meta: unknown): NeedsHuman | null {
  const raw = (meta as { needs_human?: { at?: unknown; reason?: unknown } } | null | undefined)?.needs_human;
  if (!raw || typeof raw.at !== "string") return null;
  return { at: raw.at, reason: raw.reason === "asked_for_person" ? "asked_for_person" : "out_of_knowledge" };
}
