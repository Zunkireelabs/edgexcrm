// A visitor sent a photo or file with no words. There is nothing for the AI to answer, but the visitor must not be left in silence
// and the team must know a file arrived: one short acknowledgement (office-hours aware) plus the "Needs a human" notification.
// ai_autonomy is NOT changed. A message with words AND a file goes to the AI with its words, as before.
// Same shape as holding.ts: every outside action comes in through `deps`.

import { logger } from "@/lib/logger";
import { ownerOf, requiresClaim } from "@/lib/inbox/claim-rules";
import { AI_REPLY_INDUSTRY, readAiReplyConfig } from "./config";
import { autoMessageText } from "./messages";
import type { AiReplyDeps, ChatState } from "./run";

export type AttachmentSkipReason =
  | "wrong_industry"
  | "not_website_chat"
  | "not_open"
  | "human_owns_chat"
  | "visitor_not_last"
  | "recent_ack"
  | "taken_while_sending"
  | "send_failed";

export type AttachmentDecision = { send: true } | { send: false; reason: AttachmentSkipReason };

/** Pure. A reply after the visitor's file means this turn is already answered. */
export function decideAttachmentAck(state: ChatState): AttachmentDecision {
  const skip = (reason: AttachmentSkipReason): AttachmentDecision => ({ send: false, reason });
  if (state.tenant.industry_id !== AI_REPLY_INDUSTRY) return skip("wrong_industry");
  if (!requiresClaim(state.conversation.provider)) return skip("not_website_chat");
  if (state.conversation.status !== "open") return skip("not_open");
  if (ownerOf(state.conversation)) return skip("human_owns_chat");
  if (state.lastAuthorType !== "customer") return skip("visitor_not_last");
  return { send: true };
}

export interface AttachmentDeps {
  loadState: AiReplyDeps["loadState"];
  stillUnowned: AiReplyDeps["stillUnowned"];
  sendAi: AiReplyDeps["sendAi"];
  /** Atomically record "ack sent" unless one went out less than ATTACHMENT_ACK_MIN_GAP_MS ago. true only for the caller that recorded it. */
  claimAck(tenantId: string, conversationId: string, now: number): Promise<boolean>;
  releaseAck(tenantId: string, conversationId: string): Promise<void>;
  /** The "Needs a human" bell: "<who> sent a file". Never throws. */
  notifyTeam(tenantId: string, conversationId: string): Promise<void>;
}

export type AttachmentResult = { done: "sent" } | { done: "skipped"; reason: AttachmentSkipReason };

export async function runAttachmentAck(ev: { tenantId: string; conversationId: string }, deps: AttachmentDeps, now: number = Date.now()): Promise<AttachmentResult> {
  const state = await deps.loadState(ev.tenantId, ev.conversationId);
  if (!state) return { done: "skipped", reason: "not_open" };
  const decision = decideAttachmentAck(state);
  if (!decision.send) return { done: "skipped", reason: decision.reason };

  if (!(await deps.claimAck(ev.tenantId, ev.conversationId, now))) return { done: "skipped", reason: "recent_ack" };
  try {
    if (!(await deps.stillUnowned(ev.tenantId, ev.conversationId))) {
      await deps.releaseAck(ev.tenantId, ev.conversationId);
      return { done: "skipped", reason: "taken_while_sending" };
    }
    const sent = await deps.sendAi({ ...ev, text: autoMessageText("attachment", state.channelMeta, now), kind: "attachment", reason: null, siteId: readAiReplyConfig(state.channelMeta).siteId });
    if (sent.status === "failed") {
      await deps.releaseAck(ev.tenantId, ev.conversationId);
      await deps.notifyTeam(ev.tenantId, ev.conversationId).catch(() => {});
      return { done: "skipped", reason: "send_failed" };
    }
  } catch (err) {
    await deps.releaseAck(ev.tenantId, ev.conversationId).catch(() => {});
    logger.warn({ conversationId: ev.conversationId, err: err instanceof Error ? err.message : String(err) }, "File acknowledgement was not sent");
    await deps.notifyTeam(ev.tenantId, ev.conversationId).catch(() => {});
    return { done: "skipped", reason: "send_failed" };
  }
  await deps.notifyTeam(ev.tenantId, ev.conversationId).catch(() => {});
  return { done: "sent" };
}

const inFlight = new Set<string>();

/** Ask for the file acknowledgement. Returns at once, never throws; one run per chat at a time. */
export function scheduleAttachmentAck(ev: { tenantId: string; conversationId: string }, deps: () => AttachmentDeps): void {
  if (inFlight.has(ev.conversationId)) return;
  inFlight.add(ev.conversationId);
  void (async () => {
    try {
      const result = await runAttachmentAck(ev, deps());
      logger.info({ conversationId: ev.conversationId, ...(result.done === "skipped" ? { skip: result.reason } : { sent: true }) }, "File acknowledgement");
    } catch (err) {
      logger.warn({ conversationId: ev.conversationId, err: err instanceof Error ? err.message : String(err) }, "File acknowledgement failed (the chat waits for a person)");
    } finally {
      inFlight.delete(ev.conversationId);
    }
  })();
}

