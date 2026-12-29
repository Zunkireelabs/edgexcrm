// Every time on the campaign screens is shown in the company's time zone, not the browser's.
import { formatDateTime } from "@/lib/date";

/** The instant as the company's wall-clock "YYYY-MM-DDTHH:mm" (what the date + time picker uses). */
export function toCompanyLocal(value: string | Date, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(value))
      .map((p) => [p.type, p.value])
  );
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

/** "Jan 4, 10:00 AM" (with the year when it is not this one) for a picked wall-clock time; no time-zone conversion happens. */
export function wallClockLabel(local: string): string {
  return Number.isNaN(Date.parse(`${local}:00Z`)) ? "" : formatDateTime(`${local}:00Z`, "UTC");
}

/** "Mon, Jan 4, 10:00 AM" in the company's time zone. */
export function goesOutLabel(iso: string, timeZone: string): string {
  const weekday = new Intl.DateTimeFormat("en-US", { timeZone, weekday: "short" }).format(new Date(iso));
  return `${weekday}, ${formatDateTime(iso, timeZone)}`;
}

/** "Nepal Time". */
export function timeZoneLabel(timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: "longGeneric" }).formatToParts(new Date());
  return parts.find((p) => p.type === "timeZoneName")?.value ?? timeZone;
}
