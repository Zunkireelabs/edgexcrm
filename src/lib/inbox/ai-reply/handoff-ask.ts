// EDGEX-280: before the AI hands a website chat to a counselor, what does it still need from the visitor?
// Pure. The widget asks only these fields, once; a visitor who skips is connected anyway.
import { isAnonymousVisitorHandle } from "../lead-from-conversation";
import type { WidgetAsk } from "../adapters/types";

/** The exact words the widget's "Talk to a counselor" row sends. EdgeX treats a message that is only this as asked_for_person. */
export const COUNSELOR_REQUEST_TEXT = "I'd like to talk to a counselor";

const squash = (t: string) => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** True when the visitor's newest line is the counselor row's message (not the wording regex: the same words typed by hand count too). */
export function isCounselorRequest(question: string): boolean {
  const last = question.split("\n").pop() ?? "";
  return squash(last) === squash(COUNSELOR_REQUEST_TEXT);
}

export function handoffAsk(
  conversation: { contact_display_name?: string | null; contact_phone?: string | null },
  meta: unknown
): Extract<WidgetAsk, "name" | "phone" | "name_phone"> | undefined {
  const name = conversation.contact_display_name?.trim();
  const needName = !name || isAnonymousVisitorHandle(name);
  const email = (meta as { contact_email?: unknown } | null)?.contact_email;
  const needPhone = !conversation.contact_phone?.trim() && !(typeof email === "string" && email.trim());
  if (needName && needPhone) return "name_phone";
  if (needName) return "name";
  if (needPhone) return "phone";
  return undefined;
}
