import { toCompanyLocal } from "@/industries/_shared/features/email-campaigns/lib/company-time";

/** "Today", "3 days late", "Tomorrow", "In 4 days": whole calendar days in the company's time zone. */
export function dueLabel(iso: string, timeZone: string, now = new Date()): { text: string; late: boolean } {
  const day = (value: string | Date) => Date.parse(`${toCompanyLocal(value, timeZone).slice(0, 10)}T00:00:00Z`);
  const days = Math.round((day(iso) - day(now)) / 86_400_000);
  if (days < 0) return { text: days === -1 ? "1 day late" : `${-days} days late`, late: true };
  return { text: days === 0 ? "Today" : days === 1 ? "Tomorrow" : `In ${days} days`, late: false };
}
