import { replaceHidden } from "@/lib/inbox/hidden-values";

/**
 * What may never reach a model prompt (EDGEX-87 Part B, D3): phone numbers, email addresses, passport numbers, document
 * links. Names, intake, course, notes and stage are fine. Every Home prompt builder passes its free text through
 * stripPrivate, and privacy.test.ts asserts it.
 */
const EMAIL = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
const URL_LIKE = /\b(?:https?:\/\/|www\.)\S+|\b\S+\.(?:pdf|docx?|jpe?g|png|heic)\b/gi;
// English or Nepali digits.
const D = "[0-9\u0966-\u096F]";
// 7+ digits, optionally with spaces, dashes, dots, parentheses and a leading +: a phone number.
const PHONE = new RegExp(`(?<![\\w.\u0966-\u096F])\\+?\\(?${D}(?:${D}|[\\s().-]){5,}${D}(?![\\w\u0966-\u096F])`, "g");
// A passport number: after the word "passport", the next token with at least one digit.
const PASSPORT = /\b(passport(?:\s*(?:no|number|num|#))?\.?\s*[:\-]?\s*)([A-Z]{0,2}\d[A-Z0-9-]{4,})/gi;
// A bare passport-shaped token: 1-2 letters then 6-8 digits (e.g. PA1234567).
const PASSPORT_SHAPE = /\b[A-Z]{1,2}\d{6,8}\b/g;

// A calendar date (2026-11-15, 15/11/2026) is not a phone number: it must survive the phone strip, or "deadline 2026-11-15"
// reaches the model as "[phone removed]". Dates are set aside, the strip runs, then they are put back.
const DATE_LIKE = new RegExp(`(?<![\\w\u0966-\u096F])(?:${D}{4}-${D}{2}-${D}{2}|${D}{1,2}[/.]${D}{1,2}[/.]${D}{2,4})(?![\\w\u0966-\u096F])`, "g");

/** What stripPrivate (or the model copying it) leaves where a phone or email was. */
export const PLACEHOLDER = /\[(?:(?:phone|email|link|passport) )?removed\]/i;

export function stripPrivate(text: string): string {
  const dates: string[] = [];
  const shielded = replaceHidden(text, "[phone removed]", "[email removed]").replace(DATE_LIKE, (d) => `\u0000${dates.push(d) - 1}\u0000`);
  return strip(shielded).replace(/\u0000(\d+)\u0000/g, (_m, i: string) => dates[Number(i)]);
}

function strip(text: string): string {
  return text
    .replace(EMAIL, "[email removed]")
    .replace(URL_LIKE, "[link removed]")
    .replace(PASSPORT, "$1[removed]")
    .replace(PASSPORT_SHAPE, "[passport removed]")
    .replace(PHONE, (m) => ((m.match(new RegExp(D, "g"))?.length ?? 0) >= 7 ? "[phone removed]" : m));
}
