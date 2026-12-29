"use client";

import { useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { CalendarBlankIcon, CaretDownIcon, CaretLeftIcon, CaretRightIcon } from "@/components/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { POP, SELECT_TRIGGER } from "@/components/ui/menu-tokens";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { formatTime12 } from "../lib/time-format";

// One simple dropdown of readable times — "9:00 AM", "9:30 AM", "3:00 PM" — in half-hour steps. (The browser's own
// <input type="time"> shows a 24-hour list with no AM / PM on many machines, and separate hour / minute / AM-PM boxes
// were confusing.) The value in and out is still the 24-hour "HH:MM" the rest of the system uses, or "" when
// `allowEmpty` and nothing is chosen.

/** Every half hour of the day as 24-hour "HH:MM", midnight first. */
const HALF_HOURS = Array.from({ length: 48 }, (_, i) => `${String(Math.floor(i / 2)).padStart(2, "0")}:${i % 2 === 0 ? "00" : "30"}`);

const NONE = "none"; // Radix items can't have an empty value

interface TimeOfDayPickerProps {
  value: string; // "HH:MM" 24 h, or ""
  onChange: (value: string) => void;
  /** Offer an entry that clears the value (its text is `emptyLabel`). */
  allowEmpty?: boolean;
  emptyLabel?: string;
  disabled?: boolean;
  id?: string;
  ariaLabel?: string;
  className?: string;
}

export function TimeOfDayPicker({
  value,
  onChange,
  allowEmpty = false,
  emptyLabel = "Window time",
  disabled,
  id,
  ariaLabel = "Time",
  className,
}: TimeOfDayPickerProps) {
  // a value that isn't on the half-hour grid (e.g. 10:15 saved earlier) is still listed, not silently changed
  const options = value && !HALF_HOURS.includes(value) && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? [...HALF_HOURS, value].sort() : HALF_HOURS;

  return (
    <Select value={value || NONE} disabled={disabled} onValueChange={(v) => onChange(v === NONE ? "" : v)}>
      <SelectTrigger id={id} aria-label={ariaLabel} className={cn("h-8 w-auto min-w-[7.5rem] px-2", className)}>
        <SelectValue placeholder="Pick a time" />
      </SelectTrigger>
      <SelectContent className="max-h-64">
        {(allowEmpty || !value) && <SelectItem value={NONE}>{allowEmpty ? emptyLabel : "Pick a time"}</SelectItem>}
        {options.map((t) => (
          <SelectItem key={t} value={t}>
            {formatTime12(t)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

// Calendar days are plain "YYYY-MM-DD" strings, and all the arithmetic is in UTC, so the browser's time zone can never move a day.
const utc = (day: string) => new Date(`${day}T00:00:00Z`);
const dayString = (date: Date) => date.toISOString().slice(0, 10);
const addDays = (day: string, n: number) => dayString(new Date(utc(day).getTime() + n * 86_400_000));
const addMonths = (month: string, n: number) => {
  const d = utc(`${month}-01`);
  d.setUTCMonth(d.getUTCMonth() + n);
  return dayString(d).slice(0, 7);
};
const words = (day: string, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-US", { timeZone: "UTC", ...options }).format(utc(day));
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const ARROWS: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

/** A button that opens a small month calendar. Arrows move between days, Enter picks, Escape closes. */
function DatePicker({ value, onPick, minDay, id, ariaLabel }: { value: string; onPick: (day: string) => void; minDay?: string; id?: string; ariaLabel: string }) {
  // `min` is the caller's own "now" (the company's, on campaigns), so it also says which day is today.
  const today = minDay || localToday();
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(today);
  const grid = useRef<HTMLDivElement>(null);
  const month = active.slice(0, 7);
  const first = `${month}-01`;
  const count = Number(addDays(`${addMonths(month, 1)}-01`, -1).slice(8));
  const label = value ? words(value, { weekday: "short", month: "short", day: "numeric", year: "numeric" }) : "Pick a date";
  const early = (day: string) => !!minDay && day < minDay;

  function show(day: string, focus: boolean) {
    const next = early(day) ? minDay! : day;
    setActive(next);
    if (focus) requestAnimationFrame(() => grid.current?.querySelector<HTMLButtonElement>(`[data-day="${next}"]`)?.focus());
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setActive(value && !early(value) ? value : today);
      }}
    >
      <PopoverTrigger asChild>
        {/* data-slot: dialogs size and ring every select box from it, so date and time always match */}
        <button id={id} type="button" data-slot="select-trigger" aria-label={`${ariaLabel} — date: ${label}`} className={cn(SELECT_TRIGGER, "w-auto min-w-[11.5rem]")}>
          <span className="flex items-center gap-2">
            <CalendarBlankIcon aria-hidden className="size-4 text-black/[.56]" />
            <span className={cn(!value && "text-black/[.40]")}>{label}</span>
          </span>
          <CaretDownIcon aria-hidden className="size-3.5 text-black/[.56]" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className={cn(POP, "p-3")}
        aria-label="Choose a date"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          show(value && !early(value) ? value : today, true);
        }}
      >
        <div className="mb-1.5 flex items-center">
          <span aria-live="polite" className="flex-1 pl-1.5 font-semibold">{words(first, { month: "long", year: "numeric" })}</span>
          <button type="button" aria-label="Previous month" disabled={!!minDay && month <= minDay.slice(0, 7)} onClick={() => show(`${addMonths(month, -1)}-01`, false)} className={NAV}>
            <CaretLeftIcon aria-hidden className="size-4" />
          </button>
          <button type="button" aria-label="Next month" onClick={() => show(`${addMonths(month, 1)}-01`, false)} className={NAV}>
            <CaretRightIcon aria-hidden className="size-4" />
          </button>
        </div>
        <div
          ref={grid}
          className="grid grid-cols-[repeat(7,36px)] text-center"
          onKeyDown={(e) => {
            const step = ARROWS[e.key];
            if (!step) return;
            e.preventDefault();
            show(addDays(active, step), true);
          }}
        >
          {["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((d) => (
            <span key={d} aria-hidden className="text-xs leading-7 text-black/[.56]">{d}</span>
          ))}
          {Array.from({ length: utc(first).getUTCDay() }, (_, i) => <span key={`blank-${i}`} />)}
          {Array.from({ length: count }, (_, i) => {
            const day = addDays(first, i);
            return (
              <button
                key={day}
                type="button"
                data-day={day}
                tabIndex={day === active ? 0 : -1}
                disabled={early(day)}
                aria-label={words(day, { month: "long", day: "numeric", year: "numeric" })}
                aria-pressed={day === value}
                aria-current={day === today ? "date" : undefined}
                onClick={() => {
                  onPick(day);
                  setOpen(false);
                }}
                className={cn(
                  "h-[34px] w-9 rounded-[9px] text-sm tabular-nums outline-none hover:bg-black/[.05] focus-visible:ring-2 focus-visible:ring-[#2272B4] disabled:cursor-default disabled:text-black/[.25] disabled:hover:bg-transparent",
                  day === today && "shadow-[inset_0_0_0_1px_rgba(0,0,0,.2)]",
                  day === value && "bg-ds-ink text-white hover:bg-ds-ink",
                )}
              >
                {i + 1}
              </button>
            );
          })}
        </div>
      </PopoverContent>
    </Popover>
  );
}

const NAV = "grid size-[30px] place-items-center rounded-[8px] text-black/[.56] outline-none hover:bg-black/[.05] focus-visible:ring-2 focus-visible:ring-[#2272B4] disabled:cursor-default disabled:opacity-35 disabled:hover:bg-transparent";

interface DateTimePickerProps {
  /** "YYYY-MM-DDTHH:mm" in whatever wall clock the caller works in, or "". */
  value: string;
  onChange: (value: string) => void;
  /** Earliest allowed "YYYY-MM-DDTHH:mm" (date part limits the calendar; the caller still validates the time). */
  min?: string;
  id?: string;
  ariaLabel?: string;
}

/** Date + 12-hour time with AM / PM, in place of <input type="datetime-local"> (which is 24-hour on many machines). */
export function DateTimePicker({ value, onChange, min, id, ariaLabel = "Send on" }: DateTimePickerProps) {
  const [date = "", time = ""] = value.split("T");
  return (
    <div className="flex flex-wrap items-center gap-2">
      <DatePicker id={id} ariaLabel={ariaLabel} value={date} minDay={min?.split("T")[0]} onPick={(day) => onChange(`${day}T${time || "09:00"}`)} />
      <TimeOfDayPicker
        ariaLabel={`${ariaLabel} — time`}
        className="h-9 px-2.5"
        value={time}
        onChange={(t) => onChange(date ? `${date}T${t || "09:00"}` : "")}
      />
    </div>
  );
}
