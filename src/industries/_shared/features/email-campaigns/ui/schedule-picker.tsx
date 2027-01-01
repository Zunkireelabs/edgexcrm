"use client";

import { DateTimePicker } from "@/industries/_shared/features/outreach/ui/time-of-day-picker";
import { timeZoneLabel, toCompanyLocal } from "../lib/company-time";

/** Outreach's date + time picker, read as the company's wall-clock time, with the zone named next to it. */
export function SchedulePicker({ value, onChange, timeZone }: { value: string; onChange: (value: string) => void; timeZone: string }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <DateTimePicker value={value} onChange={onChange} min={toCompanyLocal(new Date(), timeZone)} ariaLabel="Send on" />
      <span className="text-xs text-muted-foreground">{timeZoneLabel(timeZone)}</span>
    </div>
  );
}
