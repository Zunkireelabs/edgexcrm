// After a hand-off: what does a visitor get when they write again and no counselor has replied yet?
//   - less than HANDOFF_AI_RESUME_MS (2 min) since the hand-off: a short "a counselor has your chat" message (at most one per window);
//   - that long or longer: ONCE per hand-off the visitor is told "all our counselors are busy, we'll call you back" and ONE callback task
//     is created (callback-task.ts); then the AI answers again (ai_autonomy back to "autonomous"; meta.needs_human stays, the team still
//     has to follow up). The sweeper does the same by itself when the visitor writes nothing (runProactiveHandoff).
// A counselor who owns the chat, or has replied since the hand-off, keeps the AI out exactly as before.
// Same shape as holding.ts: every outside action comes in through `deps`, so the rules are unit-tested without a network or database.

import { logger } from "@/lib/logger";
import { ownerOf, requiresClaim } from "@/lib/inbox/claim-rules";
import {
  AI_REPLY_INDUSTRY,
  HANDOFF_AI_RESUME_MS,
  readAiReplyConfig,
  readNeedsHuman,
} from "./config";
import { autoMessageText } from "./messages";
import type { CallbackTaskArgs, CallbackTaskResult } from "./callback-task";
import type { AiReplyDeps, ChatState } from "./run";

export type HandoffSkipReason = "human_replied" | "recent_ack" | "taken_while_sending" | "send_failed";

/**
 * `not_handed_over`: this is not a hand-off situation, so the caller carries on with the ordinary holding-message rules.
 * `skip`: it is, and nothing is owed right now (the reason says why).
 */
export type HandoffDecision =
  | { action: "not_handed_over" }
  | { action: "skip"; reason: "human_replied" }
  | { action: "ack" }
  | { action: "resume" };

const HUMAN_AUTHOR = "human_agent";

/**
 * Pure: which of the above applies to this chat at `now` (epoch ms).
 * `proactive` is the sweeper asking on its own: there is no new visitor message, so "the visitor wrote last" is not required, and the only
 * answer worth acting on is "resume" (everything else means nothing is owed right now).
 */
export function decideHandoffFollowup(serverEnabled: boolean, state: ChatState, now: number, opts: { proactive?: boolean } = {}): HandoffDecision {
  const notHanded: HandoffDecision = { action: "not_handed_over" };
  const needs = readNeedsHuman(state.conversationMeta);
  if (!needs) return notHanded;
  if (state.tenant.industry_id !== AI_REPLY_INDUSTRY) return notHanded;
  if (!requiresClaim(state.conversation.provider) || state.conversation.status !== "open") return notHanded;
  if (ownerOf(state.conversation)) return notHanded;                // a counselor owns it: the existing rules apply
  if (!opts.proactive && state.lastAuthorType !== "customer") return notHanded;
  const cfg = readAiReplyConfig(state.channelMeta);
  if (!(serverEnabled && state.tenant.ai_enabled && cfg.enabled && cfg.siteId)) return notHanded; // AI is off for real: holding message rules
  if (state.conversation.ai_autonomy !== "off") return notHanded;

  const handedAt = Date.parse(needs.at);
  if (!Number.isFinite(handedAt)) return notHanded;
  // The AI resumed after this hand-off, and the chat is "off" again: somebody switched it off on purpose. Leave it off.
  const resumedAt = Date.parse(String((state.conversationMeta as { ai_resumed_at?: unknown } | null)?.ai_resumed_at ?? ""));
  if (Number.isFinite(resumedAt) && resumedAt >= handedAt) return notHanded;

  const humanReplied = state.lines.some((l) => l.author_type === HUMAN_AUTHOR && (!l.created_at || Date.parse(l.created_at) >= handedAt));
  if (humanReplied) return { action: "skip", reason: "human_replied" };

  if (now - handedAt >= HANDOFF_AI_RESUME_MS) return { action: "resume" };
  return opts.proactive ? notHanded : { action: "ack" };
}

export interface HandoffDeps {
  serverEnabled: boolean;
  loadState: AiReplyDeps["loadState"];
  stillUnowned: AiReplyDeps["stillUnowned"];
  sendAi: AiReplyDeps["sendAi"];
  /** Atomically record "wait message sent" unless one went out less than HANDOFF_AI_RESUME_MS ago. true only for the caller that recorded it. */
  claimWait(tenantId: string, conversationId: string, now: number): Promise<boolean>;
  releaseWait(tenantId: string, conversationId: string): Promise<void>;
  /** ai_autonomy back to "autonomous" and record meta.ai_resumed_at, only while nobody owns the chat. false if it could not. */
  resumeAi(tenantId: string, conversationId: string, now: number): Promise<boolean>;
  /** The ONE callback task for this hand-off (idempotent, never throws). */
  createCallbackTask(args: CallbackTaskArgs): Promise<CallbackTaskResult>;
}

export type HandoffResult =
  | { done: "not_handed_over" }
  | { done: "ack_sent" }
  | { done: "resumed" }
  | { done: "skipped"; reason: HandoffSkipReason };

export async function runHandoffFollowup(ev: { tenantId: string; conversationId: string }, deps: HandoffDeps, now: number = Date.now()): Promise<HandoffResult> {
  const state = await deps.loadState(ev.tenantId, ev.conversationId);
  if (!state) return { done: "not_handed_over" };
  const decision = decideHandoffFollowup(deps.serverEnabled, state, now);
  if (decision.action === "not_handed_over") return { done: "not_handed_over" };
  if (decision.action === "skip") return { done: "skipped", reason: decision.reason };

  if (decision.action === "resume") return resumeWithBusyMessage(ev, state, deps, now);

  // ack: record first (atomic, rate-limited), send second.
  if (!(await deps.claimWait(ev.tenantId, ev.conversationId, now))) return { done: "skipped", reason: "recent_ack" };
  try {
    if (!(await deps.stillUnowned(ev.tenantId, ev.conversationId))) {
      await deps.releaseWait(ev.tenantId, ev.conversationId);
      return { done: "skipped", reason: "taken_while_sending" };
    }
    const sent = await deps.sendAi({ ...ev, text: autoMessageText("handoff_wait", state.channelMeta, now), kind: "handoff_wait", reason: null, siteId: readAiReplyConfig(state.channelMeta).siteId });
    if (sent.status === "failed") {
      await deps.releaseWait(ev.tenantId, ev.conversationId);
      return { done: "skipped", reason: "send_failed" };
    }
    return { done: "ack_sent" };
  } catch (err) {
    await deps.releaseWait(ev.tenantId, ev.conversationId).catch(() => {});
    logger.warn({ conversationId: ev.conversationId, err: err instanceof Error ? err.message : String(err) }, "Hand-off wait message was not sent");
    return { done: "skipped", reason: "send_failed" };
  }
}


/**
 * The winner of the atomic "resume" (only one caller can flip ai_autonomy back) tells the visitor the team is busy and creates the callback
 * task, in that order, each failure tolerated: the AI answering again matters more than either of them.
 */
async function resumeWithBusyMessage(ev: { tenantId: string; conversationId: string }, state: ChatState, deps: HandoffDeps, now: number): Promise<HandoffResult> {
  if (!(await deps.resumeAi(ev.tenantId, ev.conversationId, now))) return { done: "skipped", reason: "taken_while_sending" };
  const hasPhone = !!state.conversation.contact_phone?.trim();
  try {
    await deps.sendAi({
      ...ev,
      text: autoMessageText("busy", state.channelMeta, now),
      kind: "busy",
      reason: null,
      siteId: readAiReplyConfig(state.channelMeta).siteId,
      // No phone yet: the widget asks for the WhatsApp number right under this message (A4 step 3).
      ...(hasPhone ? {} : { ask: "whatsapp" as const }),
    });
  } catch (err) {
    logger.warn({ conversationId: ev.conversationId, err: err instanceof Error ? err.message : String(err) }, "The busy message was not sent (the AI carries on)");
  }
  try {
    await deps.createCallbackTask({ ...ev, channelMeta: state.channelMeta, now });
  } catch (err) {
    logger.warn({ conversationId: ev.conversationId, err: err instanceof Error ? err.message : String(err) }, "The callback task was not created (the AI carries on)");
  }
  return { done: "resumed" };
}

/** The sweeper's own check: a hand-off nobody has picked up for HANDOFF_AI_RESUME_MS, even though the visitor wrote nothing since. */
export async function runProactiveHandoff(ev: { tenantId: string; conversationId: string }, deps: HandoffDeps, now: number = Date.now()): Promise<HandoffResult> {
  const state = await deps.loadState(ev.tenantId, ev.conversationId);
  if (!state) return { done: "not_handed_over" };
  const decision = decideHandoffFollowup(deps.serverEnabled, state, now, { proactive: true });
  if (decision.action === "skip") return { done: "skipped", reason: decision.reason };
  if (decision.action !== "resume") return { done: "not_handed_over" };
  if (!(await deps.stillUnowned(ev.tenantId, ev.conversationId))) return { done: "skipped", reason: "taken_while_sending" };
  return resumeWithBusyMessage(ev, state, deps, now);
}
