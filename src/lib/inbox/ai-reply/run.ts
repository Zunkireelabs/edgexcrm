// One AI reply, start to finish. All outside work (database, the Admizz AI, sending) comes in through `deps`, so the rules
// here (when to answer, when to hand over, what to drop) are unit-tested without a network or a database.

import { logger } from "@/lib/logger";
import { decideAiReply, type SkipReason } from "./decide";
import { AI_RESUME_LINE, readAiReplyConfig, type NeedsHumanReason } from "./config";
import { autoMessageText } from "./messages";
import { handoffAsk, isCounselorRequest } from "./handoff-ask";
import type { WidgetAsk } from "../adapters/types";
import { buildQuestion, type ChatLine } from "./question";
import { shrinkBlocks, type ZkBlock } from "./blocks";
import { isSearchTimeout, type AskInput, type SearchAnswer } from "./search-client";

export interface ChatState {
  channelMeta: unknown;
  tenant: { ai_enabled: boolean; industry_id: string | null };
  conversation: {
    provider: string;
    status: string;
    ai_autonomy: string;
    assignee_type: string | null;
    assigned_to_user_id: string | null;
    /** What EdgeX knows about the visitor (only loaded from the database; tests may leave them out). */
    lead_id?: string | null;
    contact_display_name?: string | null;
    contact_phone?: string | null;
  };
  lastAuthorType: string | null;
  /** conversations.meta (needs_human, ai_resumed_at, ...). Optional so older callers and tests that do not care can leave it out. */
  conversationMeta?: unknown;
  /** The newest message that is not a team-only note: lets the run notice that the visitor wrote again while the AI was thinking. */
  lastMessageId: string | null;
  /** The newest messages, oldest first. */
  lines: ChatLine[];
}

export interface AiReplyDeps {
  /** null when the server settings are missing (feature off). */
  env: { url: string; key: string } | null;
  /** Ask for cards too (INBOX_AI_REPLY_RICH). Missing or false = plain text only, exactly as before. */
  rich?: boolean;
  /** How long a rich ask may take (SEARCH_RICH_TIMEOUT_MS). */
  richTimeoutMs?: number;
  loadState(tenantId: string, conversationId: string): Promise<ChatState | null>;
  /** The id of the newest non-system message right now (compared with the one the answer was built from). */
  latestMessageId(tenantId: string, conversationId: string): Promise<string | null>;
  /** Asked again just before sending: a counselor may have clicked Accept while the AI was thinking. */
  stillUnowned(tenantId: string, conversationId: string): Promise<boolean>;
  ask(input: AskInput): Promise<SearchAnswer>;
  sendAi(args: { tenantId: string; conversationId: string; text: string; kind: "answer" | "handoff" | "holding" | "failure" | "handoff_wait" | "attachment" | "busy"; reason: NeedsHumanReason | null; siteId: string;
    /** Show this question under the message in the widget (only "whatsapp"). */
    ask?: WidgetAsk;
    /** Cards for the widget only: handed to the channel adapter, never stored in EdgeX. */
    richBlocks?: ZkBlock[];
    /** With richBlocks: the answer's own words, without the cards' fallback lines. */
    richText?: string }): Promise<{ status: string }>;
  markHandoff(args: { tenantId: string; conversationId: string; reason: NeedsHumanReason }): Promise<void>;
  /** The "While you wait for a counselor..." line went out with an answer: record it so it is said once per resume. Optional. */
  markResumeLineSent?(args: { tenantId: string; conversationId: string }): Promise<void>;
}

/** True when the AI resumed after a hand-off and has not yet said the "While you wait..." line (once per resume). */
export function needsResumeLine(conversationMeta: unknown): boolean {
  const meta = (conversationMeta ?? {}) as { ai_resumed_at?: unknown; ai_resume_line_sent_at?: unknown };
  const resumed = Date.parse(typeof meta.ai_resumed_at === "string" ? meta.ai_resumed_at : "");
  if (!Number.isFinite(resumed)) return false;
  const said = Date.parse(typeof meta.ai_resume_line_sent_at === "string" ? meta.ai_resume_line_sent_at : "");
  return !Number.isFinite(said) || said < resumed;
}

/** Where this run spent its time, for the one "AI reply timing" log line (see scheduler.ts). Never the visitor's words. */
export interface RunTiming {
  searchMs: number | null;
  mode: "rich" | "text" | null;
  sendMs: number | null;
}

export type SkipResult = SkipReason | "no_question" | "search_failed" | "taken_while_thinking" | "newer_message" | "empty_answer" | "send_failed";

export type AiReplyResult =
  | { done: "answered"; timing?: RunTiming }
  | { done: "handed_over"; reason: NeedsHumanReason; timing?: RunTiming }
  | { done: "skipped"; reason: SkipResult; /** why a search_failed happened: "search_timeout" | "search_error" */ detail?: string; timing?: RunTiming };

/** The reason code stored in conversations.meta.ai_failed and logged, or null when this result is not "the AI could not answer". */
export function aiFailedReason(result: AiReplyResult): string | null {
  if (result.done !== "skipped") return null;
  if (result.reason === "search_failed") return result.detail ?? "search_error";
  if (result.reason === "empty_answer" || result.reason === "send_failed") return result.reason;
  return null;
}

export async function runAiReply(ev: { tenantId: string; conversationId: string }, deps: AiReplyDeps): Promise<AiReplyResult> {
  const state = await deps.loadState(ev.tenantId, ev.conversationId);
  if (!state) return { done: "skipped", reason: "not_open" };

  const channelConfig = readAiReplyConfig(state.channelMeta);
  const decision = decideAiReply({
    serverEnabled: deps.env !== null,
    tenantAiEnabled: state.tenant.ai_enabled,
    industryId: state.tenant.industry_id,
    channelConfig,
    conversation: state.conversation,
    lastAuthorType: state.lastAuthorType,
  });
  if (!decision.answer) return { done: "skipped", reason: decision.reason };

  const question = buildQuestion(state.lines);
  if (!question) {
    // Nothing to answer (for example a photo with no words: process-inbound answers those with an acknowledgement instead). Not silent in
    // the logs, even though the visitor gets nothing from the AI here.
    logger.info({ conversationId: ev.conversationId, attachmentOnly: attachmentOnly(state.lines) }, "AI reply skipped: no question to answer");
    return { done: "skipped", reason: "no_question" };
  }

  const base = { url: deps.env!.url, key: deps.env!.key, siteId: channelConfig.siteId, sessionId: ev.conversationId, question };
  const timing: RunTiming = { searchMs: null, mode: null, sendMs: null };
  const searchStart = Date.now();
  // The "Talk to a counselor" row always hands over: no search, no wording guesses.
  let answer: SearchAnswer | null = isCounselorRequest(question) ? { answer: "", needsHuman: true, reason: "asked_for_person", blocks: [] } : null;
  if (deps.rich && !answer) {
    timing.mode = "rich";
    try {
      answer = await deps.ask({ ...base, rich: true, timeoutMs: deps.richTimeoutMs });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (isSearchTimeout(err)) {
        // A timeout means the search itself is slow: asking again as text would run the SAME slow search and lose too. Stop here;
        // the caller sends the visitor the "sorry for the wait" reply.
        timing.searchMs = Date.now() - searchStart;
        logger.warn({ conversationId: ev.conversationId, err: message }, "AI reply: the rich ask timed out (no text retry)");
        return { done: "skipped", reason: "search_failed", detail: "search_timeout", timing };
      }
      // Never the visitor's words. A fast failure (HTTP error, connection error, bad stream): try once more as plain text.
      logger.warn({ conversationId: ev.conversationId, err: message }, "AI reply: the rich ask failed fast, asking again as text");
    }
  }
  if (!answer) {
    timing.mode = "text";
    try {
      answer = await deps.ask(base);
    } catch (err) {
      // Never the visitor's words: ids and the error only.
      timing.searchMs = Date.now() - searchStart;
      logger.warn({ conversationId: ev.conversationId, err: err instanceof Error ? err.message : String(err) }, "AI reply: the Admizz AI did not answer");
      return { done: "skipped", reason: "search_failed", detail: isSearchTimeout(err) ? "search_timeout" : "search_error", timing };
    }
  }
  timing.searchMs = Date.now() - searchStart;

  // The visitor wrote again while the AI was thinking: this answer covers only the older words, so drop it. The caller runs
  // again (after the quiet period) and answers everything at once.
  if ((await deps.latestMessageId(ev.tenantId, ev.conversationId)) !== state.lastMessageId) return { done: "skipped", reason: "newer_message", timing };

  if (!(await deps.stillUnowned(ev.tenantId, ev.conversationId))) return { done: "skipped", reason: "taken_while_thinking", timing };

  if (answer.needsHuman) {
    const reason = answer.reason ?? "out_of_knowledge";
    const sendStart = Date.now();
    try {
      // Missing name or phone: the widget asks for just those, once, right under this message. A visitor who skips is connected anyway.
      const ask = handoffAsk(state.conversation, state.conversationMeta);
      await deps.sendAi({ ...ev, text: autoMessageText("handoff", state.channelMeta), kind: "handoff", reason, siteId: channelConfig.siteId, ...(ask ? { ask } : {}) });
    } catch (err) {
      logger.warn({ conversationId: ev.conversationId, err: err instanceof Error ? err.message : String(err) }, "AI reply: hand-off message was not sent");
    }
    timing.sendMs = Date.now() - sendStart;
    // Flag the chat even if the message failed, so the team still sees that a person is needed.
    await deps.markHandoff({ ...ev, reason });
    return { done: "handed_over", reason, timing };
  }

  // Plain text is what Inbox stores. The cards (rich mode only) ride along to the widget and are never stored.
  const shrunk = shrinkBlocks(answer.answer, answer.blocks);
  const bareText = deps.rich ? shrunk.text : answer.answer;
  if (!bareText) return { done: "skipped", reason: "empty_answer", timing };
  // The first answer after the AI resumed (a hand-off nobody picked up for 2 minutes) says so, once.
  const resumeLine = needsResumeLine(state.conversationMeta);
  const text = resumeLine ? `${AI_RESUME_LINE}\n\n${bareText}` : bareText;

  const sendStart = Date.now();
  const sent = await deps.sendAi({
    ...ev,
    text,
    kind: "answer",
    reason: null,
    siteId: channelConfig.siteId,
    ...(deps.rich && shrunk.blocks.length ? { richBlocks: shrunk.blocks, richText: resumeLine ? `${AI_RESUME_LINE}\n\n${answer.answer.trim()}` : answer.answer.trim() } : {}),
  });
  timing.sendMs = Date.now() - sendStart;
  if (sent.status === "failed") return { done: "skipped", reason: "send_failed", timing };
  if (resumeLine) await deps.markResumeLineSent?.(ev).catch((err) => logger.warn({ conversationId: ev.conversationId, err: err instanceof Error ? err.message : String(err) }, "Could not record the resume line (non-fatal)"));
  return { done: "answered", timing };
}

/** Is the visitor's newest turn only files (no words)? */
function attachmentOnly(lines: ChatLine[]): boolean {
  for (let i = lines.length - 1; i >= 0; i--) {
    const m = lines[i];
    if (m.author_type === "system") continue;
    return m.author_type === "customer" && !(m.content_text ?? "").trim() && m.has_attachments === true;
  }
  return false;
}
