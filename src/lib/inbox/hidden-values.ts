// EDGEX-307: the ONE definition of a hidden (masked) phone or email, and the check that stops one being saved or sent.
// No server imports: screens may use it too.

export const HIDDEN_NUMBER = "[hidden number]";
export const HIDDEN_EMAIL = "[hidden email]";
/** sendMessage()'s error value; the routes answer 422 with HIDDEN_VALUE_MESSAGE. */
export const HIDDEN_VALUE = "HIDDEN_VALUE";
export const HIDDEN_VALUE_MESSAGE = "This text contains a hidden phone number or email. Remove it before sending.";

/** `+977 97•• ••• 276`. Too short to hide safely: `[hidden number]`. */
export function maskPhone(phone: string): string {
  const d = asciiDigits(phone).replace(/\D/g, "").replace(/^00/, "");
  // Over 13 digits is two numbers run together: the "country code" would show the first one in full.
  if (d.length < 7 || d.length > 13) return HIDDEN_NUMBER;
  const local = d.length > 10 ? d.slice(-10) : d;
  const cc = d.length > 10 ? d.slice(0, d.length - 10) : "";
  return `${cc ? `+${cc} ` : ""}${local.slice(0, 2)}•• ••• ${local.slice(-3)}`;
}

/** `sa•••@gmail.com`. A name of one or two letters would be shown whole: `[hidden email]`. */
export function maskEmail(email: string): string {
  const [name, domain, ...rest] = email.trim().split("@");
  if (rest.length || !name || name.length < 3 || !domain?.includes(".")) return HIDDEN_EMAIL;
  return `${name.slice(0, 2)}•••@${domain}`;
}

// The exact formats above only. A lone "•", or a row of them, is ordinary text.
const HIDDEN = /\d{2}•• ••• \d{3}|•••@[^\s@•]+\.[^\s@]+|\[hidden (?:number|email)\]/;

export function containsHiddenValue(value: unknown): boolean {
  return value != null && HIDDEN.test(String(value));
}

/** `{ field: [message] }` for every named field holding a hidden value, or null. */
export function hiddenValueErrors(body: Record<string, unknown>, fields: readonly string[]): Record<string, string[]> | null {
  const bad = fields.filter((f) => containsHiddenValue(body[f]));
  return bad.length ? Object.fromEntries(bad.map((f) => [f, [HIDDEN_VALUE_MESSAGE]])) : null;
}

// --- Finding phones and emails in free text ---

export function asciiDigits(s: string): string {
  return s.replace(/[\u0966-\u096F]/g, (d) => String(d.charCodeAt(0) - 0x0966));
}

const digitsOf = (s: string) => asciiDigits(s).replace(/\D/g, "");

// English or Nepali digits. Spaces, dashes, dots and brackets may sit inside a number; anything else ends it.
const D = "[0-9\\u0966-\\u096F]";
const RUN = new RegExp(`\\+?\\(?${D}(?:(?:[^\\S\\r\\n]|[.()\\-\\u2010-\\u2015\\u2212])*${D})*`, "g");
const EMAIL = /[^\s@<>()[\]{}",;:|•]+@[^\s@<>()[\]{}",;:|•]+\.[^\s@<>()[\]{}",;:|•.]+/g;
// Clock times are set aside first, so "2026-12-23 14:30" is a date and a time, and not a number ending in "14".
const CLOCK = new RegExp(`((?<!${D})${D}{1,2}:${D}{2}(?::${D}{2})?(?!${D}))`);

const YEAR = "(?:19|20|21)\\d\\d";
const MONTH = "(?:1[0-2]|0?[1-9])";
const DAY = "(?:3[0-2]|[12]\\d|0?[1-9])"; // Nepali months can have 32 days
const DATE = `(?:${YEAR}-${MONTH}-${DAY}|${YEAR}\\.${MONTH}\\.${DAY}|${DAY}-${MONTH}-${YEAR}|${DAY}\\.${MONTH}\\.${YEAR}|${YEAR} ?- ?${YEAR})`;
const ONLY_DATES = new RegExp(`^${DATE}(?:[ .\\-]+${DATE})*$`);

/** True only when ALL of the run is dates and year ranges. */
function isDates(run: string): boolean {
  return ONLY_DATES.test(asciiDigits(run).replace(/[\u2010-\u2015\u2212]/g, "-").replace(/[()\s]+/g, " ").trim());
}

/** Calls `fn` for every run of 8 or more digits. */
function replaceRuns(text: string, fn: (run: string, digits: string) => string): string {
  return text
    .split(CLOCK)
    .map((part, i) =>
      i % 2 ? part : part.replace(RUN, (run) => {
        const digits = digitsOf(run);
        return digits.length >= 8 ? fn(run, digits) : run;
      }),
    )
    .join("");
}

/** Every email and phone-like number in the text, masked. */
export function maskAll(text: string): string {
  return replaceRuns(text.replace(EMAIL, maskEmail), (run) => (isDates(run) ? run : maskPhone(run)));
}

/** The last 10 digits (all, if fewer), without leading zeros: how two writings of one number are compared. */
const numberKey = (value: string) => digitsOf(value).replace(/^0+/, "").slice(-10);

/** Only these phones and emails (the student's own), masked. Office numbers stay readable. */
export function maskKnown(text: string, known: readonly string[]): string {
  const emails = new Set(known.filter((v) => v.includes("@")).map((v) => v.trim().toLowerCase()));
  const numbers = known.filter((v) => !v.includes("@")).flatMap((v) => v.split(/[,;/]/));
  const keys = Array.from(new Set(numbers.map(numberKey).filter((k) => k.length >= 8)));
  const full = numbers.map((v) => digitsOf(v).replace(/^0+/, ""));
  // Also the number written without its country code, which can leave fewer than 10 digits ("050 123 4567").
  const isKnown = (run: string, digits: string) => {
    const local = numberKey(run);
    return keys.some((k) => digits.includes(k)) || (local.length >= 8 && full.some((f) => f.endsWith(local)));
  };
  return replaceRuns(
    text.replace(EMAIL, (m) => (emails.has(m.toLowerCase()) ? maskEmail(m) : m)),
    (run, digits) => (isKnown(run, digits) ? maskPhone(run) : run),
  );
}

/** The emails and numbers written in a text, to feed `maskKnown`. */
export function findContacts(text: string): string[] {
  const found: string[] = text.match(EMAIL) ?? [];
  replaceRuns(text.replace(EMAIL, " "), (run, digits) => {
    if (isDates(run)) return run;
    found.push(run, ...run.split(/\s+/).filter((part) => digitsOf(part).length >= 8));
    // Something may be run together with the number ("984 123 4567 25"): also take every 10-digit stretch.
    if (digits.length > 10) for (let i = 0; i + 10 <= digits.length; i++) found.push(digits.slice(i, i + 10));
    return run;
  });
  return found;
}

/** For text already cut at `limit`: a number split there may fall below 8 digits, so the broken end goes first. */
export function maskCut(text: string, limit: number): string {
  if (text.length < limit) return maskAll(text);
  const whole = text.replace(/\S*$/, "").replace(/[\d\u0966-\u096F\s.()+\-\u2010-\u2015\u2212]*$/, "");
  return `${maskAll(whole)}…`;
}

export function hasContactDetails(text: string | null | undefined): boolean {
  return !!text && maskAll(text) !== text;
}

/** Swaps already-masked values for the given words, so a model is never handed one. */
export function replaceHidden(text: string, phone: string, email: string): string {
  return text
    .replace(/[^\s@•]{0,2}•••@[^\s@•]+\.[^\s@]+|\[hidden email\]/g, email)
    .replace(/(?:\+\d{1,3} )?\d{2}•• ••• \d{3}|\[hidden number\]/g, phone);
}
