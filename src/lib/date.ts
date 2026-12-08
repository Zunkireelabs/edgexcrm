/** Returns YYYY-MM-DD using the local clock, avoiding the UTC shift from toISOString(). */
export function toLocalDateString(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

type DateInput = string | Date | null | undefined

/**
 * EDGEX-211 step 3: the ONE way a date is shown. Display only: it never changes what is stored or sent.
 *   formatDate     → "Nov 20"            (this year)   /  "Nov 20, 2025"        (any other year)
 *   formatDateTime → "Nov 20, 4:32 PM"   (this year)   /  "Nov 20, 2025, 4:32 PM"
 *   formatTime     → "4:32 PM"
 * All three use the viewer's local time zone unless one is given, and return "—" for a missing or
 * unparseable value. A date-only string ("2026-11-30") is a calendar day, not an instant: it is shown
 * as that day in every time zone (parsing it as UTC midnight would show Nov 29 west of Greenwich).
 */
const DATE_ONLY = /^(\d{4})-(\d{2})-(\d{2})$/;

function toDate(value: DateInput): { date: Date; dateOnly: boolean } | null {
  if (!value) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : { date: value, dateOnly: false };
  const m = DATE_ONLY.exec(value.trim());
  const date = m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : { date, dateOnly: !!m };
}

function yearOf(d: Date, timeZone?: string): number {
  return timeZone ? Number(new Intl.DateTimeFormat("en-US", { year: "numeric", timeZone }).format(d)) : d.getFullYear();
}

function dayOptions(date: Date, timeZone?: string): Intl.DateTimeFormatOptions {
  const sameYear = yearOf(date, timeZone) === yearOf(new Date(), timeZone);
  return { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) };
}

export function formatDate(value: DateInput, timeZone?: string): string {
  const p = toDate(value);
  if (!p) return "—";
  // A date-only value has no time zone to convert: format it as the local calendar day it was built as.
  return p.date.toLocaleDateString("en-US", { ...dayOptions(p.date, p.dateOnly ? undefined : timeZone), timeZone: p.dateOnly ? undefined : timeZone });
}

export function formatDateTime(value: DateInput, timeZone?: string): string {
  const p = toDate(value);
  if (!p) return "—";
  if (p.dateOnly) return formatDate(value, timeZone); // no time of day to show
  return p.date.toLocaleString("en-US", { ...dayOptions(p.date, timeZone), hour: "numeric", minute: "2-digit", timeZone });
}

/** "Feb 2027": a month + year (an intake start date). Same input rules as formatDate; "—" for a missing or unparseable value. */
export function formatMonthYear(value: DateInput): string {
  const p = toDate(value);
  if (!p) return "—";
  return p.date.toLocaleDateString("en-US", { month: "short", year: "numeric" });
}

export function formatTime(value: DateInput, timeZone?: string): string {
  const p = toDate(value);
  if (!p || p.dateOnly) return "—";
  return p.date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone });
}

export function formatRelativeTime(dateString: string): string {
  const date = new Date(dateString);
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffDays = Math.floor(diffMs / (1000 * 60 * 60 * 24));

  if (diffDays === 0) {
    const diffHours = Math.floor(diffMs / (1000 * 60 * 60));
    if (diffHours === 0) {
      const diffMinutes = Math.floor(diffMs / (1000 * 60));
      return diffMinutes <= 1 ? "Just now" : `${diffMinutes} minutes ago`;
    }
    return diffHours === 1 ? "1 hour ago" : `${diffHours} hours ago`;
  }
  if (diffDays === 1) return "Yesterday";
  if (diffDays < 7) return `${diffDays} days ago`;

  return formatDate(date);
}
