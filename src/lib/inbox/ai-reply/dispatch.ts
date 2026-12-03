// What happens to a visitor's new message on a website chat, decided in ONE place so a fresh message and the restart-recovery sweeper
// (sweeper.ts) follow exactly the same rules.
//   - a file with no words → acknowledge it (attachment.ts), no AI call;
//   - AI on for this chat    → the AI answers after the quiet period (scheduler.ts);
//   - AI off for this chat   → after a hand-off: a wait message, or the AI resumes after 2 min (handoff.ts); otherwise the once-per-chat
//                              holding message (holding.ts).
// Never throws. A counsellor-owned chat gets nothing from any of these.

import { logger } from "@/lib/logger";
import { aiReplyServerEnabled } from "./config";
import { scheduleAttachmentAck } from "./attachment";
import { realAttachmentDeps } from "./attachment-deps";
import { runHandoffFollowup, type HandoffDeps } from "./handoff";
import { realHandoffDeps } from "./handoff-deps";
import { scheduleHoldingMessage } from "./holding";
import { realHoldingDeps } from "./holding-deps";
import { scheduleAiReply } from "./scheduler";
import { isTapOfLastCards } from "./tap-labels";

export interface VisitorTurn {
  tenantId: string;
  conversationId: string;
  provider: string;
  aiAutonomy: string;
  assigneeType: string | null;
  /** The visitor's newest message has files but no words. */
  attachmentOnly: boolean;
  /** The visitor's words, to recognize a tap on a card EdgeX just sent (then the AI starts at once). Never logged. */
  text?: string | null;
  /** Timing only: when the webhook arrived here, and the message's own created_at, both in ms. */
  receivedAt?: number;
  createdAtMs?: number | null;
}

export type TurnRoute = "none" | "attachment_ack" | "ai" | "off_chat";

/** Pure: which path this turn takes. */
export function routeVisitorTurn(t: Pick<VisitorTurn, "provider" | "aiAutonomy" | "assigneeType" | "attachmentOnly">, serverEnabled: boolean): TurnRoute {
  if (t.provider !== "chatwoot" || t.assigneeType === "human") return "none";
  if (t.attachmentOnly) return "attachment_ack";
  if (t.aiAutonomy === "autonomous" && serverEnabled) return "ai";
  return "off_chat";
}

const offChatInFlight = new Set<string>();

export interface OffChatDeps {
  handoff: () => HandoffDeps;
  holding: (ev: { tenantId: string; conversationId: string }) => void;
  scheduleAi: (ev: { tenantId: string; conversationId: string }) => void;
}

const realOffChatDeps: OffChatDeps = {
  handoff: realHandoffDeps,
  holding: (ev) => scheduleHoldingMessage(ev, realHoldingDeps),
  scheduleAi: scheduleAiReply,
};

/** AI-off chat: the hand-off follow-up first; when this is not a hand-off, the holding message rules as before. Returns at once, never throws. */
export function scheduleOffChatReply(ev: { tenantId: string; conversationId: string }, deps: OffChatDeps = realOffChatDeps): void {
  if (offChatInFlight.has(ev.conversationId)) return;
  offChatInFlight.add(ev.conversationId);
  void (async () => {
    try {
      const result = await runHandoffFollowup(ev, deps.handoff());
      if (result.done === "not_handed_over") deps.holding(ev);
      else if (result.done === "resumed") {
        logger.info({ conversationId: ev.conversationId }, "AI resumes after a hand-off nobody picked up");
        deps.scheduleAi(ev);
      } else if (result.done === "skipped") logger.info({ conversationId: ev.conversationId, skip: result.reason }, "Hand-off follow-up skipped");
      else logger.info({ conversationId: ev.conversationId }, "Hand-off wait message sent");
    } catch (err) {
      // Never the visitor's words. The chat waits for a person, as before.
      logger.warn({ conversationId: ev.conversationId, err: err instanceof Error ? err.message : String(err) }, "Hand-off follow-up failed (the chat waits for a person)");
    } finally {
      offChatInFlight.delete(ev.conversationId);
    }
  })();
}

export interface DispatchHooks {
  serverEnabled: () => boolean;
  scheduleAi: (ev: { tenantId: string; conversationId: string; receivedAt?: number; createdAtMs?: number | null }, opts?: { debounceMs?: number }) => void;
  scheduleOffChat: (ev: { tenantId: string; conversationId: string }) => void;
  scheduleAttachmentAck: (ev: { tenantId: string; conversationId: string }) => void;
}

const realHooks: DispatchHooks = {
  serverEnabled: aiReplyServerEnabled,
  scheduleAi: scheduleAiReply,
  scheduleOffChat: scheduleOffChatReply,
  scheduleAttachmentAck: (ev) => scheduleAttachmentAck(ev, realAttachmentDeps),
};

/** Start whatever reply this visitor turn is owed. Returns the route taken (for logs and tests). Never throws. */
export function dispatchVisitorTurn(t: VisitorTurn, hooks: DispatchHooks = realHooks): TurnRoute {
  try {
    const route = routeVisitorTurn(t, hooks.serverEnabled());
    const ev = { tenantId: t.tenantId, conversationId: t.conversationId };
    if (route === "attachment_ack") hooks.scheduleAttachmentAck(ev);
    else if (route === "ai") {
      // A tap on a card EdgeX itself just sent is a finished thought: no quiet period. Anything typed keeps the normal one.
      const tap = isTapOfLastCards(t.conversationId, t.text);
      hooks.scheduleAi({ ...ev, receivedAt: t.receivedAt, createdAtMs: t.createdAtMs }, tap ? { debounceMs: 0 } : undefined);
    }
    else if (route === "off_chat") hooks.scheduleOffChat(ev);
    return route;
  } catch (err) {
    logger.warn({ conversationId: t.conversationId, err: err instanceof Error ? err.message : String(err) }, "Could not start the reply for a visitor message (the chat waits for a person)");
    return "none";
  }
}
