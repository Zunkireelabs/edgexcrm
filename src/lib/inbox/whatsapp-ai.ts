// EDGEX-291: the AI answers on WhatsApp, with sentences from the client's own website, or hands the chat to a counselor.
//
// A path of its own. The website chat's run.ts / decide.ts / dispatch.ts / handoff.ts / failure.ts are not involved; only its
// timer (scheduler.ts) is reused, as a second instance. Everything that touches the outside world comes in through `deps`.
//
// The rules, in short: read everything fresh; trust nothing the answer service returns; the last thing before a send is one
// conditional write on the chat row (Accept writes to the same row, so the database puts the two in order); when in doubt,
// hand over, with the alert before the message. Nothing the student or the AI wrote is ever logged.

import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "@/lib/logger";
import { createAuditLog } from "@/lib/api/audit";
import { createServiceClient } from "@/lib/supabase/server";
import { OWNERLESS_FILTER, ownerOf } from "./claim-rules";
import { isSendBlocked, parseOptOutCommand } from "./opt-out";
import { sendMessage, type SendMessageResult } from "./send-message";
import { ASKED_MESSAGE, handOverToTeam, isAskForPerson } from "./whatsapp-person-request";
import { channelCoversContact, readWhatsappAiConfig, whatsappAiEnv } from "./whatsapp-ai-config";
import { AI_REPLY_INDUSTRY, readNeedsHuman } from "./ai-reply/config";
import { createAiReplyScheduler } from "./ai-reply/scheduler";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any>;
type Meta = Record<string, unknown>;

export const SOURCE = "whatsapp_ai";
/** conversations.meta.wa_ai_since: the AI only answers messages that arrived after this (set by START and "Give back to AI"). */
export const AI_SINCE_KEY = "wa_ai_since";
/** conversations.meta.wa_ai_reply_to: the student message a run has claimed. Set by the last check, so two runs can't both send. */
const REPLY_TO_KEY = "wa_ai_reply_to";
/** A question older than this when we get to it (its event was stuck, or the server was down) is for a person. */
const TOO_OLD_MS = 30 * 60_000;

const ASK_TIMEOUT_MS = 12_000;
const QUESTION_WINDOW_MS = 10 * 60_000;
const MAX_QUESTION_CHARS = 500;
const MAX_ANSWER_CHARS = 2000;
const MAX_HISTORY = 6;
const MAX_HISTORY_CHARS = 1000;
const MAX_START_OVERS = 3;
const START_OVER_WAIT_MS = 2_000;
const PER_HOUR = 10;
const PER_DAY = 30;
const HOUR = 3600_000;

export const FIRST_REPLY_LINE = `I'm an AI assistant. Type "counselor" to talk to a person, or STOP to end automatic replies.`;

export type Cause = "asked_for_person" | "sensitive" | "language" | "out_of_knowledge" | "unavailable" | "file" | "limit" | "too_long";

const UNSURE = "I don't have a sure answer to that. I'm asking a counselor to join this chat.";
const CANT_NOW = "Sorry, I can't answer right now. I'm asking a counselor to join this chat.";

/** What the student is told when the chat goes to a counselor. */
export function studentMessage(cause: Cause, studentText: string, hasFile = true): string {
  switch (cause) {
    case "asked_for_person":
      return ASKED_MESSAGE;
    case "file":
      return `Thanks for the ${hasFile ? "file" : "message"}. I'm asking a counselor to look at it.`;
    case "unavailable":
    case "limit":
      return CANT_NOW;
    case "language":
      return /[ऀ-ॿ]/.test(studentText)
        ? "यो प्रश्नको सही जवाफ हाम्रो काउन्सेलरले दिनुहुनेछ। म उहाँलाई यो च्याटमा बोलाउँदैछु।"
        : "Yo prashna ko sahi jawaf hamro counselor le dinuhunechha. Ma uhalai yo chat ma bolaudaichhu.";
    default:
      return UNSURE;
  }
}

const TEAM_TEXT: Record<Cause, string> = {
  asked_for_person: "asked to talk to a counselor",
  sensitive: "asked about something a counselor should handle",
  language: "asked in Nepali about something a counselor should answer",
  out_of_knowledge: "asked something the AI could not answer",
  unavailable: "is waiting: the AI could not answer right now",
  file: "sent a file",
  limit: "has had a lot of AI replies and needs a counselor",
  too_long: "sent a long message for a counselor to read",
};

// ── what the answer service said ────────────────────────────────────────────────────────────────────────────────────

export type ServiceVerdict =
  | { ok: true; basis: "kb" | "smalltalk"; answer: string; sources: { title: string; url: string }[] }
  | { ok: false; cause: Cause };

const SERVICE_REASONS: ReadonlySet<string> = new Set(["asked_for_person", "sensitive", "language", "out_of_knowledge", "unavailable"]);

const bare = (host: string) => host.replace(/^www\./, "");

/** An https link to the client's own website (with or without www.), on the default port and with no login in it. */
function isOurLink(url: unknown, siteHost: string): url is string {
  if (typeof url !== "string" || /\s/.test(url) || !siteHost) return false;
  try {
    const u = new URL(url);
    return u.protocol === "https:" && !u.username && !u.password && !u.port && bare(u.hostname) === bare(siteHost);
  } catch {
    return false;
  }
}

/** Reads the service's stream. Anything that is not exactly a usable answer for OUR site is a hand-over. */
export function judgeServiceReply(body: string, siteId: string, siteHost: string): ServiceVerdict {
  const done: Meta[] = [];
  for (const line of body.split("\n")) {
    if (!line.startsWith("data:")) continue;
    try {
      const event = JSON.parse(line.slice(5).trim()) as unknown;
      if (event && typeof event === "object" && (event as Meta).type === "done") done.push(event as Meta);
    } catch {
      // not an event
    }
  }
  if (done.length !== 1) return { ok: false, cause: "unavailable" };
  const e = done[0];
  if (e.site_id !== siteId) return { ok: false, cause: "unavailable" };
  if (e.needs_human === true) {
    const reason = e.needs_human_reason;
    return { ok: false, cause: typeof reason === "string" && SERVICE_REASONS.has(reason) ? (reason as Cause) : "out_of_knowledge" };
  }
  if (e.needs_human !== false) return { ok: false, cause: "unavailable" };

  const answer = typeof e.answer === "string" ? e.answer.trim() : "";
  if (!answer || answer.length > MAX_ANSWER_CHARS) return { ok: false, cause: "unavailable" };
  if (e.answer_basis === "smalltalk") return { ok: true, basis: "smalltalk", answer, sources: [] };
  if (e.answer_basis !== "kb") return { ok: false, cause: "unavailable" };

  const sources = e.sources;
  if (!Array.isArray(sources) || sources.length === 0) return { ok: false, cause: "unavailable" };
  const clean: { title: string; url: string }[] = [];
  for (const s of sources) {
    const url = (s as { url?: unknown } | null)?.url;
    if (!isOurLink(url, siteHost)) return { ok: false, cause: "unavailable" };
    const title = (s as { title?: unknown }).title;
    clean.push({ title: typeof title === "string" ? title.slice(0, 200) : "", url });
  }
  return { ok: true, basis: "kb", answer, sources: clean };
}

type History = { role: "user" | "assistant"; content: string }[];

/** One try, 12 seconds. Any failure (network, timeout, 401, 403, 429, a broken stream) is "unavailable". */
export async function askService(
  env: { url: string; key: string },
  input: { siteId: string; siteHost: string; conversationId: string; question: string; history: History },
  fetchImpl: typeof fetch = fetch,
): Promise<ServiceVerdict> {
  try {
    const res = await fetchImpl(`${env.url}/api/v1/query/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-EdgeX-Key": env.key },
      body: JSON.stringify({ site_id: input.siteId, session_id: input.conversationId, question: input.question, channel: "whatsapp", history: input.history }),
      signal: AbortSignal.timeout(ASK_TIMEOUT_MS),
    });
    if (!res.ok) return { ok: false, cause: "unavailable" };
    return judgeServiceReply(await res.text(), input.siteId, input.siteHost);
  } catch {
    return { ok: false, cause: "unavailable" };
  }
}

// ── reading the chat ────────────────────────────────────────────────────────────────────────────────────────────────

interface Line {
  id: string;
  direction: string;
  author_type: string;
  content_text: string | null;
  created_at: string;
  status: string | null;
  attachments: unknown;
  ai_metadata: unknown;
  queued_at?: string | null;
  provider_message_id?: string | null;
  provider_timestamp?: string | null;
  interactive_reply?: unknown;
}

/** A location, contact card or similar: its content_text is the adapter's label, not anything the student wrote. */
function isUnreadable(line: Line): boolean {
  return (line.interactive_reply as { kind?: unknown } | null | undefined)?.kind === "unreadable";
}

interface Snapshot {
  chat: { channel_id: string; status: string; ai_autonomy: string; assignee_type: string | null; assigned_to_user_id: string | null; external_contact_id: string; contact_phone: string | null; meta: Meta | null };
  channelMeta: unknown;
  /** The conversation as the student sees it, newest first: no team notes, no drafts, nothing that failed to send. */
  lines: Line[];
}

function reachedTheStudent(m: Line): boolean {
  // A reaction (a thumbs-up) arrives with no words and no file. It is not the student saying anything.
  if (m.direction === "inbound") return !!m.content_text?.trim() || (Array.isArray(m.attachments) && m.attachments.length > 0);
  if (m.status === "draft" || m.status === "failed" || m.status === "rejected") return false;
  // a team-only note ("Nisha accepted this chat") is written without queued_at or a provider id
  return !(m.author_type === "system" && !m.queued_at && !m.provider_message_id);
}

/**
 * Everything a reply needs, read now, or null when the AI has no business in this chat: a switch off, the company's AI off,
 * not education, the channel inactive, the chat closed, the AI off, someone owns it, it is waiting for a person, or STOP.
 */
export async function loadIfAiMayAnswer(db: Db, tenantId: string, conversationId: string): Promise<Snapshot | null> {
  if (!whatsappAiEnv()) return null;
  const { data, error } = await db
    .from("conversations")
    .select("channel_id, status, ai_autonomy, assignee_type, assigned_to_user_id, external_contact_id, contact_phone, meta")
    .eq("id", conversationId)
    .eq("tenant_id", tenantId)
    .eq("provider", "whatsapp")
    .maybeSingle();
  if (error || !data) return null;
  const chat = data as Snapshot["chat"];
  if (chat.status !== "open" || chat.ai_autonomy !== "autonomous" || ownerOf(chat) || readNeedsHuman(chat.meta)) return null;

  const channel = await coveringChannel(db, tenantId, chat.channel_id, chat.external_contact_id);
  if (!channel) return null;
  if (await stopped(db, tenantId, chat)) return null;

  const lines = await readLines(db, tenantId, conversationId);
  return lines ? { chat, channelMeta: channel.meta, lines } : null;
}

/** The conversation as the student sees it, newest first (no team notes, nothing that failed to send), or null when it can't be read. */
async function readLines(db: Db, tenantId: string, conversationId: string): Promise<Line[] | null> {
  const { data: rows, error } = await db
    .from("messages")
    .select("id, direction, author_type, content_text, created_at, provider_timestamp, status, attachments, ai_metadata, interactive_reply, queued_at, provider_message_id")
    .eq("conversation_id", conversationId)
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: false })
    .limit(80);
  return error ? null : ((rows ?? []) as Line[]).filter(reachedTheStudent);
}

interface Coverage {
  channel: { meta: unknown; status: unknown } | null;
  tenant: { ai_enabled?: unknown; industry_id?: unknown } | null;
}

/** The channel and company rows the switches are read from. "error" when they can't be read (then nothing may be concluded). */
async function fetchCoverage(db: Db, tenantId: string, channelId: string): Promise<Coverage | "error"> {
  const [{ data: channel, error: chErr }, { data: tenant, error: tErr }] = await Promise.all([
    db.from("inbox_channels").select("meta, status").eq("id", channelId).eq("tenant_id", tenantId).eq("provider", "whatsapp").maybeSingle(),
    db.from("tenants").select("ai_enabled, industry_id").eq("id", tenantId).maybeSingle(),
  ]);
  if (chErr || tErr) return "error";
  return { channel: channel as Coverage["channel"], tenant: tenant as Coverage["tenant"] };
}

/** Do the company's AI, the channel and its list of test numbers cover this contact? (The server switch is checked by the callers.) */
function coverageCovers(c: Coverage, externalContactId: string): { meta: unknown } | null {
  if (!c.channel || !c.tenant) return null;
  if (c.tenant.ai_enabled !== true || c.tenant.industry_id !== AI_REPLY_INDUSTRY) return null;
  return channelCoversContact(c.channel, externalContactId) ? { meta: c.channel.meta } : null;
}

/** The chat's channel, only if every switch covers this contact and the company has AI on. */
async function coveringChannel(db: Db, tenantId: string, channelId: string, externalContactId: string): Promise<{ meta: unknown } | null> {
  if (!whatsappAiEnv()) return null;
  const c = await fetchCoverage(db, tenantId, channelId);
  return c === "error" ? null : coverageCovers(c, externalContactId);
}

/** Has this person typed STOP? If that can't be read, the answer is yes. */
async function stopped(db: Db, tenantId: string, chat: { external_contact_id: string; contact_phone: string | null; meta: Meta | null }): Promise<boolean> {
  const bsuid = chat.meta?.wa_bsuid;
  try {
    return await isSendBlocked(db, {
      tenantId,
      provider: "whatsapp",
      contact: { external_contact_id: chat.external_contact_id, contact_phone: chat.contact_phone, bsuid: typeof bsuid === "string" ? bsuid : null },
      kind: "automated",
    });
  } catch {
    return true;
  }
}

/**
 * What the student is waiting for an answer to: their messages since the last reply. Null when there are none. An AI answer
 * covers messages only up to the one it replied to (its reply_to): a message saved while that answer was on its way out is
 * older than the answer's row and still waiting.
 */
export function unanswered(snap: Snapshot, now: number): { newest: Line; theirs: Line[]; earlier: Line[] } | null {
  const since = Date.parse(String(snap.chat.meta?.[AI_SINCE_KEY] ?? ""));
  const run: Line[] = [];
  const answered = new Set<string>();
  for (const [i, line] of snap.lines.entries()) {
    if (line.direction !== "inbound") {
      const ai = line.ai_metadata as { source?: unknown; reply_to?: unknown } | null;
      const replyTo = ai?.source === SOURCE ? ai.reply_to : null;
      // anything but an AI answer to a message we can still see ends the run
      if (typeof replyTo !== "string" || !snap.lines.slice(i + 1).some((l) => l.id === replyTo)) break;
      answered.add(replyTo);
      continue;
    }
    if (answered.has(line.id)) break;
    if (Number.isFinite(since) && !(Date.parse(line.created_at) > since)) break;
    run.push(line);
  }
  if (run.length === 0) return null;
  const newest = run[0];
  const theirs = run.filter((l) => l === newest || now - Date.parse(l.created_at) <= QUESTION_WINDOW_MS);
  if (parseOptOutCommand(newest.content_text) === "stop") return null;
  return { newest, theirs: theirs.reverse(), earlier: snap.lines.filter((l) => !run.includes(l)) };
}

function historyFrom(earlier: Line[]): History {
  const out: History = [];
  for (const line of earlier) {
    if (out.length === MAX_HISTORY) break;
    const text = (line.content_text ?? "").trim();
    if (!text || line.author_type === "system" || isUnreadable(line)) continue;
    if (line.author_type === "ai_agent" && (line.ai_metadata as { source?: unknown } | null)?.source === "opt_out") continue;
    out.push({ role: line.direction === "inbound" ? "user" : "assistant", content: text.slice(0, MAX_HISTORY_CHARS) });
  }
  return out.reverse();
}

// ── one reply ───────────────────────────────────────────────────────────────────────────────────────────────────────

export interface WhatsappAiDeps {
  db: () => Promise<Db>;
  ask: (input: { siteId: string; siteHost: string; conversationId: string; question: string; history: History }) => Promise<ServiceVerdict>;
  send: (input: { tenantId: string; conversationId: string; content: string; aiMetadata: Meta }) => Promise<SendMessageResult>;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

export type WhatsappAiResult = { done: "answered" } | { done: "handed_over"; cause: Cause } | { done: "nothing" };

async function handOver(db: Db, ev: { tenantId: string; conversationId: string }, cause: Cause, studentText: string, hasFile = true): Promise<WhatsappAiResult> {
  const flagged = await handOverToTeam(db, {
    tenantId: ev.tenantId,
    conversationId: ev.conversationId,
    reason: cause === "asked_for_person" ? "asked_for_person" : "out_of_knowledge",
    ...(cause !== "asked_for_person" && { detail: cause }),
    teamText: cause === "file" && !hasFile ? "sent a message the AI can't read" : TEAM_TEXT[cause],
    studentText: studentMessage(cause, studentText, hasFile),
    onlyWhileAiIsOn: true,
  });
  if (!flagged) return { done: "nothing" };
  await createAuditLog({
    tenantId: ev.tenantId,
    userId: null,
    action: "inbox.whatsapp_ai_handover",
    entityType: "conversation",
    entityId: ev.conversationId,
    changes: { cause: { old: null, new: cause } },
  });
  return { done: "handed_over", cause };
}

export async function aiMessages(db: Db, ev: { tenantId: string; conversationId: string }, sinceMs: number): Promise<Line[] | null> {
  const { data, error } = await db
    .from("messages")
    .select("id, status, created_at, ai_metadata")
    .eq("conversation_id", ev.conversationId)
    .eq("tenant_id", ev.tenantId)
    .eq("author_type", "ai_agent")
    .eq("ai_metadata->>source", SOURCE)
    .gte("created_at", new Date(sinceMs).toISOString());
  return error ? null : ((data ?? []) as Line[]);
}

/**
 * The last check before an answer goes out, as ONE conditional write on the chat row: still open, AI on, nobody owns it, not
 * waiting for a person. The same statement claims the message, so a second run at the same moment gets no row. True = send.
 */
export async function claimForReply(db: Db, args: { tenantId: string; conversationId: string; messageId: string; meta: Meta | null }): Promise<boolean> {
  const { data, error } = await db
    .from("conversations")
    .update({ ai_autonomy: "autonomous", meta: { ...(args.meta ?? {}), [REPLY_TO_KEY]: args.messageId } })
    .eq("id", args.conversationId)
    .eq("tenant_id", args.tenantId)
    .eq("provider", "whatsapp")
    .eq("ai_autonomy", "autonomous")
    .eq("status", "open")
    .or(OWNERLESS_FILTER)
    .or(`meta->>${REPLY_TO_KEY}.is.null,meta->>${REPLY_TO_KEY}.neq.${args.messageId}`)
    .is("meta->needs_human", null)
    .select("id")
    .maybeSingle();
  return !error && !!data;
}

/** Answer this chat's waiting message, hand it over, or do nothing. Never sends more than one message. */
export async function runWhatsappAiReply(ev: { tenantId: string; conversationId: string }, deps: WhatsappAiDeps): Promise<WhatsappAiResult> {
  const startedAt = deps.now();
  const db = await deps.db();

  for (let attempt = 0; attempt <= MAX_START_OVERS; attempt++) {
    if (attempt > 0) await deps.sleep(START_OVER_WAIT_MS);

    const snap = await loadIfAiMayAnswer(db, ev.tenantId, ev.conversationId);
    if (!snap) return { done: "nothing" };
    const waiting = unanswered(snap, deps.now());
    if (!waiting) return { done: "nothing" };

    const texts = waiting.theirs.filter((l) => !isUnreadable(l)).map((l) => (l.content_text ?? "").trim()).filter(Boolean);
    const question = texts.join("\n");
    // By the time the student sent it, not by when we saved it: a message whose processing was stuck for hours looks new.
    const age = deps.now() - Date.parse(waiting.newest.provider_timestamp ?? waiting.newest.created_at);
    if (age >= SWEEP_MAX_AGE_MS) return { done: "nothing" };
    if (age >= TOO_OLD_MS) return handOver(db, ev, "unavailable", question);
    if (!question) return handOver(db, ev, "file", "", waiting.theirs.some((l) => !isUnreadable(l)));
    if (isAskForPerson(question) || texts.some((t) => isAskForPerson(t))) return handOver(db, ev, "asked_for_person", question);
    if (question.length > MAX_QUESTION_CHARS) return handOver(db, ev, "too_long", question);

    const today = await aiMessages(db, ev, deps.now() - 24 * HOUR);
    if (!today) return { done: "nothing" };
    const sent = today.filter((m) => m.status !== "failed");
    if (sent.length >= PER_DAY || sent.filter((m) => deps.now() - Date.parse(m.created_at) <= HOUR).length >= PER_HOUR) return handOver(db, ev, "limit", question);

    const { siteId, siteHost } = readWhatsappAiConfig(snap.channelMeta);
    const verdict = await deps.ask({ siteId, siteHost, conversationId: ev.conversationId, question, history: historyFrom(waiting.earlier) });

    // Read again. If the student wrote while we waited, this answer is to yesterday's question: start over.
    const fresh = await loadIfAiMayAnswer(db, ev.tenantId, ev.conversationId);
    if (!fresh) return { done: "nothing" };
    const still = unanswered(fresh, deps.now());
    if (!still) return { done: "nothing" };
    if (still.newest.id !== waiting.newest.id) continue;

    if (!verdict.ok) return handOver(db, ev, verdict.cause, question);
    // The site we asked for must still be the site this channel is set to.
    const freshConfig = readWhatsappAiConfig(fresh.channelMeta);
    if (freshConfig.siteId !== siteId || freshConfig.siteHost !== siteHost) return { done: "nothing" };

    const everything = await aiMessages(db, ev, 0);
    if (!everything) return { done: "nothing" };
    const already = everything.filter((m) => (m.ai_metadata as { reply_to?: unknown } | null)?.reply_to === waiting.newest.id);
    if (already.some((m) => m.status !== "failed")) return { done: "nothing" };
    if (already.length > 0) return handOver(db, ev, "unavailable", question);

    const parts = [verdict.answer];
    // G4: a two-country answer comes from two pages: each link, at most two
    if (verdict.basis === "kb") parts.push(...[...new Set(verdict.sources.map((s) => s.url))].slice(0, 2));
    // G3: the AI says what it is again after a day of silence from it, not only the very first time
    if (!everything.some((m) => m.status !== "failed" && deps.now() - Date.parse(m.created_at) <= 24 * HOUR)) parts.push(FIRST_REPLY_LINE);

    // The last check. The channel switch again, then ONE conditional write on the chat row, then the send and nothing between.
    if (!(await coveringChannel(db, ev.tenantId, fresh.chat.channel_id, fresh.chat.external_contact_id))) return { done: "nothing" };
    if (!(await claimForReply(db, { tenantId: ev.tenantId, conversationId: ev.conversationId, messageId: waiting.newest.id, meta: fresh.chat.meta }))) return { done: "nothing" };

    let result: SendMessageResult;
    try {
      result = await deps.send({
        tenantId: ev.tenantId,
        conversationId: ev.conversationId,
        content: parts.join("\n"),
        aiMetadata: { source: SOURCE, kind: "answer", basis: verdict.basis, sources: verdict.sources, site_id: siteId, reply_to: waiting.newest.id, ms: deps.now() - startedAt },
      });
    } catch (err) {
      logger.warn({ conversationId: ev.conversationId, errName: err instanceof Error ? err.name : typeof err }, "whatsapp ai: the send threw");
      return handOver(db, ev, "unavailable", question);
    }
    if (result.status === "failed") return handOver(db, ev, "unavailable", question);
    return { done: "answered" };
  }

  // The student kept writing. A person will do better than a fourth try.
  const snap = await loadIfAiMayAnswer(db, ev.tenantId, ev.conversationId);
  return snap ? handOver(db, ev, "unavailable", "") : { done: "nothing" };
}

export function realWhatsappAiDeps(): WhatsappAiDeps {
  return {
    db: async () => (await createServiceClient()) as unknown as Db,
    ask: (input) => {
      const env = whatsappAiEnv();
      return env ? askService(env, input) : Promise.resolve({ ok: false, cause: "unavailable" });
    },
    send: ({ tenantId, conversationId, content, aiMetadata }) => sendMessage({ tenantId, conversationId, content, author: { type: "ai_agent", aiMetadata } }),
    now: () => Date.now(),
    sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  };
}

// Made on first use: this module is imported by the website chat's sweeper, which must not need anything from here to load.
let instance: ReturnType<typeof createAiReplyScheduler> | null = null;
function scheduler() {
  return (instance ??= newScheduler());
}

const newScheduler = () => createAiReplyScheduler({
  run: async (ev) => {
    const result = await runWhatsappAiReply(ev, realWhatsappAiDeps());
    logger.info({ conversationId: ev.conversationId, result: result.done, ...(result.done === "handed_over" && { cause: result.cause }) }, "whatsapp ai");
    return result.done === "answered" ? { done: "answered" } : { done: "skipped", reason: "not_open" };
  },
  // Something threw inside the run (a database error). The student must not be left with nothing.
  onAiFailed: async (ev) => {
    const db = (await createServiceClient()) as unknown as Db;
    if (await loadIfAiMayAnswer(db, ev.tenantId, ev.conversationId)) await handOver(db, ev, "unavailable", "");
  },
});

/** A WhatsApp message arrived and nothing else handled it. Returns at once; the reply runs after 2 quiet seconds. Never throws. */
export function scheduleWhatsappAiReply(tenantId: string, conversationId: string): void {
  if (!whatsappAiEnv()) return;
  scheduler().schedule({ tenantId, conversationId });
}

// ── when the AI comes on ────────────────────────────────────────────────────────────────────────────────────────────

/** Should a brand-new WhatsApp chat start with the AI on? Any doubt, including a failed read, is "off". */
export async function initialWhatsappAi(
  db: Db,
  args: { tenantId: string; channelId: string; externalContactId: string; contactPhone: string | null; bsuid: string | null; leadId: string | null },
): Promise<"autonomous" | "off"> {
  try {
    if (!(await coveringChannel(db, args.tenantId, args.channelId, args.externalContactId))) return "off";
    if (await stopped(db, args.tenantId, { external_contact_id: args.externalContactId, contact_phone: args.contactPhone, meta: args.bsuid ? { wa_bsuid: args.bsuid } : null })) return "off";
    if (args.leadId) {
      const { data, error } = await db.from("leads").select("assigned_to").eq("id", args.leadId).eq("tenant_id", args.tenantId).maybeSingle();
      if (error || !data || (data as { assigned_to?: string | null }).assigned_to) return "off";
    }
    return "autonomous";
  } catch {
    return "off";
  }
}

/** After a START that really lifted a STOP: the AI comes back, unless someone has the chat or the student is waiting for a person. */
export async function resumeAiAfterStart(db: Db, tenantId: string, conversationId: string, now: number = Date.now()): Promise<boolean> {
  try {
    if (!whatsappAiEnv()) return false;
    const { data } = await db
      .from("conversations")
      .select("channel_id, external_contact_id, contact_phone, meta")
      .eq("id", conversationId)
      .eq("tenant_id", tenantId)
      .eq("provider", "whatsapp")
      .maybeSingle();
    const chat = data as { channel_id: string; external_contact_id: string; contact_phone: string | null; meta: Meta | null } | null;
    if (!chat) return false;
    if (!(await coveringChannel(db, tenantId, chat.channel_id, chat.external_contact_id))) return false;
    if (await stopped(db, tenantId, chat)) return false;
    const { data: on } = await db
      .from("conversations")
      .update({ ai_autonomy: "autonomous", meta: { ...(chat.meta ?? {}), [AI_SINCE_KEY]: new Date(now).toISOString() } })
      .eq("id", conversationId)
      .eq("tenant_id", tenantId)
      .eq("status", "open")
      .or(OWNERLESS_FILTER)
      .is("meta->needs_human", null)
      .select("id")
      .maybeSingle();
    return !!on;
  } catch (err) {
    logger.warn({ conversationId, errName: err instanceof Error ? err.name : typeof err }, "whatsapp ai: could not switch the AI back on after START");
    return false;
  }
}

/**
 * A student wrote in a chat someone closed or snoozed while the AI had it: open it again, or nobody would answer or be told.
 * Only when the AI is still on, nobody owns it and the switches cover it. Never throws. True = it was reopened.
 */
export async function reopenForAi(db: Db, tenantId: string, conversationId: string): Promise<boolean> {
  try {
    if (!whatsappAiEnv()) return false;
    const { data } = await db
      .from("conversations")
      .select("channel_id, status, ai_autonomy, assignee_type, assigned_to_user_id, external_contact_id")
      .eq("id", conversationId)
      .eq("tenant_id", tenantId)
      .eq("provider", "whatsapp")
      .maybeSingle();
    const chat = data as Omit<Snapshot["chat"], "contact_phone" | "meta"> | null;
    if (!chat || chat.status === "open" || chat.ai_autonomy !== "autonomous" || ownerOf(chat)) return false;
    if (!(await coveringChannel(db, tenantId, chat.channel_id, chat.external_contact_id))) return false;
    const { data: opened } = await db
      .from("conversations")
      .update({ status: "open" })
      .eq("id", conversationId)
      .eq("tenant_id", tenantId)
      .in("status", ["closed", "snoozed"])
      .eq("ai_autonomy", "autonomous")
      .or(OWNERLESS_FILTER)
      .select("id")
      .maybeSingle();
    return !!opened;
  } catch (err) {
    logger.warn({ conversationId, errName: err instanceof Error ? err.name : typeof err }, "whatsapp ai: could not reopen the chat");
    return false;
  }
}

/** Why "Give back to AI" is not possible for this chat right now, in words for the person asking, or null when it is. */
export async function whyNotGiveBack(
  db: Db,
  tenantId: string,
  chat: { channel_id: string; status: string; ai_autonomy: string; external_contact_id: string; contact_phone: string | null; meta: Meta | null; assignee_type: string | null; assigned_to_user_id: string | null },
): Promise<string | null> {
  if (chat.status !== "open") return "This chat is closed. Reopen it first.";
  if (chat.ai_autonomy === "autonomous" && !ownerOf(chat)) return "The AI is already answering this chat.";
  if (!(await coveringChannel(db, tenantId, chat.channel_id, chat.external_contact_id))) return "AI replies aren't switched on for this chat.";
  if (await stopped(db, tenantId, chat)) return "This student typed STOP, so the AI can't answer them until they type START.";
  return null;
}

// ── after a restart ─────────────────────────────────────────────────────────────────────────────────────────────────

const SWEEP_MIN_AGE_MS = 30_000;
const SWEEP_RETRY_MAX_AGE_MS = 30 * 60_000;
const SWEEP_MAX_AGE_MS = 24 * HOUR;
const SWEEP_MAX_TRIES = 3;
/** chat id -> the message this process has already tried to answer, and how often. */
const tried = new Map<string, { messageId: string; tries: number }>();

/** Test hook. */
export function resetSweepMemory(): void {
  tried.clear();
}

/** Once a minute: students the AI owes an answer and didn't give one (a restart lost the timer). Never throws. */
export async function sweepWhatsappAi(
  now: number = Date.now(),
  client?: Db,
  schedule: (tenantId: string, conversationId: string) => void = scheduleWhatsappAiReply,
  busy: (conversationId: string) => boolean = (id) => scheduler().has(id),
): Promise<{ restarted: number; handedOver: number }> {
  const out = { restarted: 0, handedOver: 0 };
  if (!whatsappAiEnv()) return out;
  try {
    const db = client ?? ((await createServiceClient()) as unknown as Db);
    const { data, error } = await db
      .from("conversations")
      .select("id, tenant_id")
      .eq("provider", "whatsapp")
      .eq("status", "open")
      .eq("ai_autonomy", "autonomous")
      .or(OWNERLESS_FILTER)
      .gte("last_message_at", new Date(now - SWEEP_MAX_AGE_MS).toISOString())
      .order("last_message_at", { ascending: true })
      .limit(100);
    if (error) throw new Error(error.message);

    for (const row of (data ?? []) as { id: string; tenant_id: string }[]) {
      if (busy(row.id)) continue;
      try {
        const snap = await loadIfAiMayAnswer(db, row.tenant_id, row.id);
        const waiting = snap && unanswered(snap, now);
        if (!waiting) continue;
        const age = now - Date.parse(waiting.newest.created_at);
        if (!(age >= SWEEP_MIN_AGE_MS && age < SWEEP_MAX_AGE_MS)) continue;

        const before = tried.get(row.id);
        const tries = before?.messageId === waiting.newest.id ? before.tries : 0;
        if (age >= SWEEP_RETRY_MAX_AGE_MS || tries >= SWEEP_MAX_TRIES) {
          const text = waiting.theirs.map((l) => l.content_text ?? "").join("\n");
          if ((await handOver(db, { tenantId: row.tenant_id, conversationId: row.id }, "unavailable", text)).done === "handed_over") out.handedOver++;
          continue;
        }
        if (tried.size > 5_000) tried.clear();
        tried.set(row.id, { messageId: waiting.newest.id, tries: tries + 1 });
        schedule(row.tenant_id, row.id);
        out.restarted++;
      } catch (err) {
        logger.warn({ conversationId: row.id, errName: err instanceof Error ? err.name : typeof err }, "whatsapp ai: the restart pass failed for a chat");
      }
    }
  } catch (err) {
    logger.warn({ errName: err instanceof Error ? err.name : typeof err }, "whatsapp ai: the restart pass failed");
  }
  return out;
}

// ── when a switch goes off ──────────────────────────────────────────────────────────────────────────────────────────

/**
 * G1: an emergency stop must not leave chats saying "AI replying" with nobody answering. Every WhatsApp chat the AI still has
 * but no switch covers any more (the server switch, the company's AI, the channel inactive or not covering this number) is
 * switched to AI off. If its student is waiting for an answer, the chat is flagged for a person (it shows in "Needs you") and the
 * team is alerted. The student is told nothing, and no five-minute step starts, so nothing is ever sent from here. Runs whether or
 * not the server switch is on. Owned chats are not touched. A switch that can't be read means nothing is concluded. Never throws.
 */
export async function stopWhatsappAiWhereNotCovered(client?: Db, now: number = Date.now()): Promise<{ stopped: number; flagged: number }> {
  const out = { stopped: 0, flagged: 0 };
  try {
    const db = client ?? ((await createServiceClient()) as unknown as Db);
    const envOn = !!whatsappAiEnv();
    const { data, error } = await db
      .from("conversations")
      .select("id, tenant_id, channel_id, external_contact_id")
      .eq("provider", "whatsapp")
      .eq("ai_autonomy", "autonomous")
      .or(OWNERLESS_FILTER)
      .limit(500);
    if (error) throw new Error(error.message);

    const cache = new Map<string, Coverage | "error">();
    for (const row of (data ?? []) as { id: string; tenant_id: string; channel_id: string; external_contact_id: string }[]) {
      try {
        if (envOn) {
          const key = `${row.tenant_id}|${row.channel_id}`;
          if (!cache.has(key)) cache.set(key, await fetchCoverage(db, row.tenant_id, row.channel_id));
          const c = cache.get(key)!;
          if (c === "error" || coverageCovers(c, row.external_contact_id)) continue;
        }
        const { data: off, error: offErr } = await db
          .from("conversations")
          .update({ ai_autonomy: "off" })
          .eq("id", row.id)
          .eq("tenant_id", row.tenant_id)
          .eq("provider", "whatsapp")
          .eq("ai_autonomy", "autonomous")
          .or(OWNERLESS_FILTER)
          .select("id")
          .maybeSingle();
        if (offErr || !off) continue;
        out.stopped++;

        const { data: chat } = await db.from("conversations").select("channel_id, status, ai_autonomy, assignee_type, assigned_to_user_id, external_contact_id, contact_phone, meta").eq("id", row.id).eq("tenant_id", row.tenant_id).maybeSingle();
        if (!chat) continue;
        const lines = await readLines(db, row.tenant_id, row.id);
        const waiting = lines && unanswered({ chat: chat as Snapshot["chat"], channelMeta: null, lines }, now);
        if (!waiting || now - Date.parse(waiting.newest.provider_timestamp ?? waiting.newest.created_at) >= SWEEP_MAX_AGE_MS) continue;
        const flagged = await handOverToTeam(db, {
          tenantId: row.tenant_id,
          conversationId: row.id,
          reason: "ai_stopped",
          detail: "ai_stopped",
          teamText: "is waiting: AI replies were switched off",
          studentText: null,
          startFiveMinutes: false,
          now,
        });
        if (flagged) {
          out.flagged++;
          await createAuditLog({ tenantId: row.tenant_id, userId: null, action: "inbox.whatsapp_ai_stopped", entityType: "conversation", entityId: row.id, changes: { ai_autonomy: { old: "autonomous", new: "off" } } });
        }
      } catch (err) {
        logger.warn({ conversationId: row.id, errName: err instanceof Error ? err.name : typeof err }, "whatsapp ai: could not stop the AI on a chat");
      }
    }
  } catch (err) {
    logger.warn({ errName: err instanceof Error ? err.name : typeof err }, "whatsapp ai: the stop pass failed");
  }
  return out;
}
