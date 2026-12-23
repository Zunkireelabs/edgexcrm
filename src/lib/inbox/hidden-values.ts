// EDGEX-307: the ONE definition of a hidden (masked) phone or email, and the check that stops one being saved or sent.
// No server imports: screens may use it too.

export const HIDDEN_NUMBER = "[hidden number]";
export const HIDDEN_EMAIL = "[hidden email]";
/** sendMessage()'s error value; the routes answer 422 with HIDDEN_VALUE_MESSAGE. */
export const HIDDEN_VALUE = "HIDDEN_VALUE";
export const HIDDEN_VALUE_MESSAGE = "This text contains a hidden phone number or email. Remove it before sending.";

/** `+977 97•• ••• 276`. Too short to hide safely: `[hidden number]`. */
export function maskPhone(phone: string): string {
  const d = phone.replace(/\D/g, "").replace(/^00/, "");
  if (d.length < 7) return HIDDEN_NUMBER;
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
