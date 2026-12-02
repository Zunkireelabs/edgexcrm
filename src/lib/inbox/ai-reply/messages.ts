// The automatic messages a visitor can get, in their inside-hours and outside-hours wording. Pure: pass the channel's meta and "now".
// Inside office hours the wording is exactly what it always was. Outside, each message says when a person will reply.

import {
  AI_FAILED_MESSAGE,
  ATTACHMENT_ACK_MESSAGE,
  HANDOFF_MESSAGE,
  HANDOFF_WAIT_MESSAGE,
  HOLDING_MESSAGE,
} from "./config";
import { closedSentence, isOpen, readOfficeHours } from "./office-hours";

export type AutoMessageKind = "handoff" | "holding" | "failure" | "handoff_wait" | "attachment";

/** The part before the "We're closed now..." sentence, outside hours. */
const CLOSED_LEAD: Record<AutoMessageKind, string> = {
  handoff: "Thanks, I've passed your question to our counsellors.",
  holding: "Thanks for your message.",
  failure: "Sorry for the wait.",
  handoff_wait: "Your chat is with our counsellors.",
  attachment: "Thanks, we've received your file.",
};

const OPEN_TEXT: Record<AutoMessageKind, string> = {
  handoff: HANDOFF_MESSAGE,
  holding: HOLDING_MESSAGE,
  failure: AI_FAILED_MESSAGE,
  handoff_wait: HANDOFF_WAIT_MESSAGE,
  attachment: ATTACHMENT_ACK_MESSAGE,
};

/** The text to send for this kind of message, right now, on a channel with these settings (`channelMeta` = inbox_channels.meta). */
export function autoMessageText(kind: AutoMessageKind, channelMeta: unknown, now: number = Date.now()): string {
  const hours = readOfficeHours(channelMeta);
  if (isOpen(now, hours)) return OPEN_TEXT[kind];
  return `${CLOSED_LEAD[kind]} ${closedSentence(now, hours)}`;
}
