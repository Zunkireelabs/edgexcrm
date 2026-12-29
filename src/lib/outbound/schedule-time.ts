// The one check for "send later" times, shared by the email and SMS campaign routes and their timers.
import { apiError, apiValidationError } from "@/lib/api/response";
import { zonedTimeToUtc } from "@/lib/sms/quiet-hours";

// Same limits and messages as Outreach's schedule route.
const MIN_LEAD_MS = 5 * 60 * 1000;
const MAX_LEAD_MS = 90 * 24 * 60 * 60 * 1000;
/** A scheduled campaign found later than this (server off, events lost) is not sent. */
export const SCHEDULE_MAX_LATE_MS = 24 * 60 * 60 * 1000;
const LOCAL_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/;

/** The parts of "YYYY-MM-DDTHH:mm", or null when it is not a real date and time. */
function parseLocal(value: unknown): [number, number, number, number, number] | null {
  const m = typeof value === "string" ? LOCAL_TIME_RE.exec(value) : null;
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const asUtc = new Date(Date.UTC(y, mo - 1, d, h, mi));
  return asUtc.toISOString().slice(0, 16) === value ? [y, mo, d, h, mi] : null;
}

/** `value` is the company's wall-clock time. Returns the instant, or the response to send back. */
export function parseScheduleTime(value: unknown, timeZone: string): { ok: true; sendAt: Date } | { ok: false; response: Response } {
  const local = parseLocal(value);
  if (!local) return { ok: false, response: apiValidationError({ send_at_local: ["A valid date and time is required"] }) };
  const sendAt = zonedTimeToUtc(...local, timeZone);
  const delta = sendAt.getTime() - Date.now();
  if (delta < MIN_LEAD_MS) return { ok: false, response: apiError("SCHEDULE_TOO_SOON", "Pick a time at least 5 minutes from now.", 422) };
  if (delta > MAX_LEAD_MS) return { ok: false, response: apiError("SCHEDULE_TOO_FAR", "Pick a time within the next 90 days.", 422) };
  return { ok: true, sendAt };
}
