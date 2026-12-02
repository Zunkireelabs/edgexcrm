// The automatic messages a visitor can get, in their inside-hours and outside-hours wording. Pure: pass the channel's meta and "now".
// Inside office hours the wording is exactly what it always was. Outside, each message says when a person will reply.

import {
  AI_FAILED_MESSAGE,
  ATTACHMENT_ACK_MESSAGE,
  HANDOFF_BUSY_MESSAGE,
  HANDOFF_MESSAGE,
  HANDOFF_WAIT_MESSAGE,
  HOLDING_MESSAGE,
} from "./config";
import { closedSentence, isOpen, nextOpening, readOfficeHours } from "./office-hours";

export type AutoMessageKind = "handoff" | "holding" | "failure" | "handoff_wait" | "attachment" | "busy";

/** The part before the "We're closed now..." sentence, outside hours. */
const CLOSED_LEAD: Record<AutoMessageKind, string> = {
  handoff: "I've passed your question to our counselors.",
  holding: "Thanks!",
  failure: "Sorry for the wait.",
  handoff_wait: "Your chat is with our team.",
  attachment: "Got your file!",
  busy: "All our counselors are busy right now.",
};

const OPEN_TEXT: Record<AutoMessageKind, string> = {
  handoff: HANDOFF_MESSAGE,
  holding: HOLDING_MESSAGE,
  failure: AI_FAILED_MESSAGE,
  handoff_wait: HANDOFF_WAIT_MESSAGE,
  attachment: ATTACHMENT_ACK_MESSAGE,
  busy: HANDOFF_BUSY_MESSAGE,
};

/** The text to send for this kind of message, right now, on a channel with these settings (`channelMeta` = inbox_channels.meta). */
export function autoMessageText(kind: AutoMessageKind, channelMeta: unknown, now: number = Date.now()): string {
  const hours = readOfficeHours(channelMeta);
  if (isOpen(now, hours)) return OPEN_TEXT[kind];
  if (kind === "busy") {
    const next = nextOpening(now, hours);
    return next ? `We're closed now. We'll call you back from ${next}, so please keep your phone ready.` : "We're closed now. We'll call you back as soon as we're back, so please keep your phone ready.";
  }
  return `${CLOSED_LEAD[kind]} ${closedSentence(now, hours)}`;
}
