// Office hours for the Admizz website chat: when a person is likely to reply, and what to tell the visitor when nobody is in.
// Pure functions (no clock of their own, no network, no database). Stored on the channel at
// inbox_channels.meta.website_chat_ai.officeHours: { timezone, days: [0..6] (0 = Sunday), open: "HH:MM", close: "HH:MM" }.
// A close time at or before the open time (an overnight shift) is not supported; the settings validation refuses it.

export interface OfficeHours {
  /** An IANA time zone name, e.g. "Asia/Kathmandu". */
  timezone: string;
  /** 0 = Sunday ... 6 = Saturday. */
  days: number[];
  /** "HH:MM", 24 hour clock, the first minute people are in. */
  open: string;
  /** "HH:MM", the first minute people are out (18:00 means the last minute in is 17:59). */
  close: string;
}

/** What applies when a channel has no hours saved. Sadin confirms the real Admizz hours; edit them in the Website chat card. */
export const DEFAULT_OFFICE_HOURS: OfficeHours = { timezone: "Asia/Kathmandu", days: [0, 1, 2, 3, 4, 5], open: "10:00", close: "18:00" };

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
/** A closing time may also be "24:00" (open until midnight). */
const CLOSE_TIME = /^(([01]\d|2[0-3]):[0-5]\d|24:00)$/;

function minutesOf(hhmm: string): number {
  const m = /^(\d\d):(\d\d)$/.exec(hhmm);
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
}

function validTimezone(tz: unknown): tz is string {
  if (typeof tz !== "string" || !tz.trim()) return false;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The saved hours when they are complete and sensible, otherwise the defaults (a half-saved value must never close the chat all day). */
export function readOfficeHours(meta: unknown): OfficeHours {
  const raw = (meta as { website_chat_ai?: { officeHours?: unknown } } | null | undefined)?.website_chat_ai?.officeHours;
  const parsed = parseOfficeHours(raw);
  return parsed.ok ? parsed.value : DEFAULT_OFFICE_HOURS;
}

export type ParsedOfficeHours = { ok: true; value: OfficeHours } | { ok: false; errors: string[] };

/** Validate hours from the settings screen. */
export function parseOfficeHours(raw: unknown): ParsedOfficeHours {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, errors: ["Office hours must be an object"] };
  const { timezone, days, open, close } = raw as Record<string, unknown>;
  const errors: string[] = [];
  if (!validTimezone(timezone)) errors.push("Choose a valid time zone, for example Asia/Kathmandu");
  const dayList = Array.isArray(days) ? days : null;
  if (!dayList || dayList.length === 0 || dayList.some((d) => !Number.isInteger(d) || (d as number) < 0 || (d as number) > 6)) {
    errors.push("Pick at least one open day");
  }
  if (typeof open !== "string" || !TIME.test(open)) errors.push("Opening time must look like 10:00");
  if (typeof close !== "string" || !CLOSE_TIME.test(close)) errors.push("Closing time must look like 18:00 (or 24:00 for midnight)");
  if (errors.length === 0 && minutesOf(close as string) <= minutesOf(open as string)) errors.push("Closing time must be after the opening time");
  if (errors.length) return { ok: false, errors };
  const uniqueDays = [...new Set(dayList as number[])].sort((a, b) => a - b);
  return { ok: true, value: { timezone: timezone as string, days: uniqueDays, open: open as string, close: close as string } };
}

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** The weekday (0 = Sunday) and minutes since midnight in the given time zone at this moment. */
function localParts(now: number, timezone: string): { day: number; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: timezone, weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(now));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  const day = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(get("weekday"));
  return { day, minutes: Number(get("hour")) * 60 + Number(get("minute")) };
}

/** Is somebody in right now? `now` is epoch milliseconds. */
export function isOpen(now: number, hours: OfficeHours = DEFAULT_OFFICE_HOURS): boolean {
  const { day, minutes } = localParts(now, hours.timezone);
  return hours.days.includes(day) && minutes >= minutesOf(hours.open) && minutes < minutesOf(hours.close);
}

/** "Nepal time" for Kathmandu, otherwise the zone name, so the visitor knows whose clock the time is on. */
export function timezoneLabel(timezone: string): string {
  return timezone === "Asia/Kathmandu" ? "Nepal time" : `${timezone.replace(/_/g, " ")} time`;
}

/** "10:00" -> "10:00 AM", "18:30" -> "6:30 PM". */
export function formatClock(hhmm: string): string {
  const total = minutesOf(hhmm);
  const h = Math.floor(total / 60);
  const m = total % 60;
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, "0")} ${h % 24 < 12 ? "AM" : "PM"}`;
}

/**
 * When the team is next in, worded for the visitor: "10:00 AM today (Nepal time)" before opening, "10:00 AM tomorrow (Nepal time)",
 * or "10:00 AM on Sunday (Nepal time)" further out. null when no day is open at all.
 */
export function nextOpening(now: number, hours: OfficeHours = DEFAULT_OFFICE_HOURS): string | null {
  const { day, minutes } = localParts(now, hours.timezone);
  const openAt = minutesOf(hours.open);
  for (let offset = 0; offset <= 7; offset++) {
    const d = (day + offset) % 7;
    if (!hours.days.includes(d)) continue;
    if (offset === 0 && minutes >= openAt) continue; // today's opening is already behind us
    const when = offset === 0 ? "today" : offset === 1 ? "tomorrow" : `on ${WEEKDAYS[d]}`;
    return `${formatClock(hours.open)} ${when} (${timezoneLabel(hours.timezone)})`;
  }
  return null;
}

/** "We're closed now. A counsellor will reply from 10:00 AM tomorrow (Nepal time)." */
export function closedSentence(now: number, hours: OfficeHours = DEFAULT_OFFICE_HOURS): string {
  const next = nextOpening(now, hours);
  return next ? `We're closed now. A counsellor will reply from ${next}.` : "We're closed now. A counsellor will reply as soon as we're back.";
}

/**
 * Is the website chat "online" for this channel right now? A channel with no AI chat settings (not the Admizz chat) is always online:
 * the default hours are Admizz-specific. Shared by the session and status endpoints so they can never disagree.
 */
export function channelOnline(meta: unknown, now: number = Date.now()): boolean {
  const configured = (meta as { website_chat_ai?: unknown } | null | undefined)?.website_chat_ai;
  return configured ? isOpen(now, readOfficeHours(meta)) : true;
}
