// The question sent to the Admizz AI: what the visitor wrote since the last reply (from anyone), so a burst such as
// "Study in the UK" / "Ok" / "Fast" is answered once, in context. Capped: at most the last 3 lines, only from the last 10 minutes
// (the newest line is always kept), so old unanswered messages can never pile up into a long question that misses the greeting path.

import { MAX_QUESTION_CHARS, QUESTION_MAX_AGE_MS, QUESTION_MAX_LINES } from "./config";

export interface ChatLine {
  author_type: string;
  content_text: string | null;
  /** ISO time the message was created. A line without one is treated as recent. */
  created_at?: string | null;
  /** The message carries files or photos (only known where the state is loaded from the database). */
  has_attachments?: boolean;
}

/** `messages` oldest first. System notes (e.g. "X accepted this chat") are ignored. Empty when the visitor said nothing new. */
export function buildQuestion(messages: ChatLine[], max: number = MAX_QUESTION_CHARS, now: number = Date.now()): string {
  const lines: string[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.author_type === "system") continue;
    if (m.author_type !== "customer") break;       // an earlier reply: only what came after it is new
    const text = (m.content_text ?? "").trim();
    if (!text) continue;
    if (lines.length >= QUESTION_MAX_LINES) break;  // the last 3 lines only
    const at = m.created_at ? Date.parse(m.created_at) : NaN;
    if (lines.length > 0 && Number.isFinite(at) && now - at > QUESTION_MAX_AGE_MS) break;   // older than 10 minutes (the newest line always stays)
    lines.unshift(text);
  }
  let joined = lines.join("\n");
  // Too long: keep the newest words (the oldest lines go first, then the start of what is left).
  if (joined.length > max) joined = joined.slice(joined.length - max).trimStart();
  return joined;
}
