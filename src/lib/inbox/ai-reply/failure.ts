// "Never silent": when the AI was on but could not answer this visitor turn (the search failed or was too slow, the answer was
// empty, sending it failed, or something threw), the visitor ALWAYS gets one short message, and the team is told.
// Not the holding message: that is for AI-off and stays once per chat. This one is once per visitor TURN, and the AI stays ON, because a
// slow or failed call is transient (we do not set ai_autonomy off).
// Same shape as run.ts / holding.ts: every outside action comes in through `deps`, so the rules are unit-tested without a network.

import { logger } from "@/lib/logger";
import { ownerOf, requiresClaim } from "@/lib/inbox/claim-rules";
import { AI_REPLY_INDUSTRY, readAiReplyConfig } from "./config";
import { autoMessageText } from "./messages";
import type { AiReplyDeps, ChatState } from "./run";

export type FailureSkipReason =
  | "wrong_industry"
  | "not_website_chat"
  | "not_open"
  | "human_owns_chat"
  | "visitor_not_last"
  | "taken_while_sending"
  | "send_failed";

export type FailureDecision = { send: true } | { send: false; reason: FailureSkipReason };

/**
 * Send when the chat is an open, unowned website chat in the right industry and the visitor's message is still the newest
 * (so there is exactly one message per turn: a reply after it means nothing more is owed).
 */
export function decideFailureMessage(state: ChatState): FailureDecision {
  const skip = (reason: FailureSkipReason): FailureDecision => ({ send: false, reason });
  if (state.tenant.industry_id !== AI_REPLY_INDUSTRY) return skip("wrong_industry");
  if (!requiresClaim(state.conversation.provider)) return skip("not_website_chat");
  if (state.conversation.status !== "open") return skip("not_open");
  if (ownerOf(state.conversation)) return skip("human_owns_chat");
  if (state.lastAuthorType !== "customer") return skip("visitor_not_last");
  return { send: true };
}

export interface FailureDeps {
  loadState: AiReplyDeps["loadState"];
  stillUnowned: AiReplyDeps["stillUnowned"];
  sendAi: AiReplyDeps["sendAi"];
  /** Record conversations.meta.ai_failed = { at, reason } and notify the team ("Needs a human"). Only while nobody owns the chat. */
  markAiFailed(args: { tenantId: string; conversationId: string; reason: string }): Promise<void>;
}

export type FailureResult =
  | { done: "sent"; sendMs: number }
  | { done: "skipped"; reason: FailureSkipReason; sendMs?: number };

export async function runFailureMessage(ev: { tenantId: string; conversationId: string }, deps: FailureDeps, reason: string): Promise<FailureResult> {
  const state = await deps.loadState(ev.tenantId, ev.conversationId);
  if (!state) return { done: "skipped", reason: "not_open" };

  const decision = decideFailureMessage(state);
  if (!decision.send) return { done: "skipped", reason: decision.reason };

  // A counsellor may have clicked Accept in the last moment: then the chat is theirs and a bot message would be noise.
  if (!(await deps.stillUnowned(ev.tenantId, ev.conversationId))) return { done: "skipped", reason: "taken_while_sending" };

  const siteId = readAiReplyConfig(state.channelMeta).siteId;
  const sendStart = Date.now();
  let sent = false;
  try {
    const result = await deps.sendAi({ ...ev, text: autoMessageText("failure", state.channelMeta), kind: "failure", reason: null, siteId });
    sent = result.status !== "failed";
  } catch (err) {
    logger.warn({ conversationId: ev.conversationId, err: err instanceof Error ? err.message : String(err) }, "AI failure message was not sent");
  }
  const sendMs = Date.now() - sendStart;

  // Flag the chat even if the message did not go out, so the team still sees that the AI could not answer. A failing flag never
  // fails the turn.
  try {
    await deps.markAiFailed({ ...ev, reason });
  } catch (err) {
    logger.warn({ conversationId: ev.conversationId, err: err instanceof Error ? err.message : String(err) }, "AI failure flag was not recorded (non-fatal)");
  }
  return sent ? { done: "sent", sendMs } : { done: "skipped", reason: "send_failed", sendMs };
}

/**
 * The scheduler's hook. Never throws; logs every skip with its reason at info level (never the visitor's words).
 * Returns how long the failure message took to send, for the timing log.
 */
export async function handleAiFailure(ev: { tenantId: string; conversationId: string }, deps: () => FailureDeps, reason: string): Promise<{ sendMs: number | null }> {
  try {
    const result = await runFailureMessage(ev, deps(), reason);
    if (result.done === "skipped") {
      logger.info({ conversationId: ev.conversationId, failure: reason, skip: result.reason }, "AI failure message skipped");
      return { sendMs: result.sendMs ?? null };
    }
    logger.info({ conversationId: ev.conversationId, failure: reason }, "AI failure message sent");
    return { sendMs: result.sendMs };
  } catch (err) {
    logger.warn({ conversationId: ev.conversationId, err: err instanceof Error ? err.message : String(err) }, "AI failure message failed (the chat waits for a person)");
    return { sendMs: null };
  }
}
