"use client";

// Dispatches on field.type + operator arity. Text/number/date use native
// inputs (two, side by side, for `between`/`date_between`) — no calendar
// picker dependency, per the Phase 3 brief (§1: no react-day-picker). select/
// multiselect/uuid/relation reuse the existing FilterOptionList verbatim for
// list-shaped operators (is_any_of/is_none_of/has_all) — that component
// (search + checkbox rows + clear) is the one piece of today's filter UI
// worth keeping, and the brief explicitly forbids forking it.

import type { ReactNode } from "react";
import { CalendarBlankIcon, MagnifyingGlassIcon } from "@/components/icons";
import { cn } from "@/lib/utils";
import { FIELD_BOX } from "./toolbar/tokens";
import { SuggestInput, type SuggestGroup } from "@/components/ui/suggest-input";
import { FilterOptionList, type FilterOption } from "@/components/ui/filter-dropdown";
import type { FieldDef, FilterCondition, FilterValue } from "@/lib/filters/types";
import { RELATIVE_DATE_PRESETS } from "./condition-defaults";

const NO_VALUE_OPS = new Set(["is_empty", "is_not_empty", "is_true", "is_false"]);
const LIST_OPS = new Set(["is_any_of", "is_none_of", "has_all"]);
const RELATIVE_DATE_OPS = new Set(["within_last", "within_next"]);

/** A text field in the new look (thin ring, dark ring on focus, no blue glow) with an optional 15px leading icon. */
function ValueBox({ icon, className, ...props }: { icon?: ReactNode } & React.ComponentProps<"input">) {
  return (
    <div className="relative min-w-0 flex-1">
      {icon && <span className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-black/[.56] [&>svg]:size-[15px]">{icon}</span>}
      <input {...props} className={cn(FIELD_BOX, icon ? "pl-8 pr-2.5" : "px-2.5", className)} />
    </div>
  );
}

// The native calendar button sits invisibly over the leading icon, so clicking the icon opens the picker
// and the field keeps its full width for the date text.
const DATE_BOX =
  "[&::-webkit-calendar-picker-indicator]:absolute [&::-webkit-calendar-picker-indicator]:left-2 [&::-webkit-calendar-picker-indicator]:top-1/2 [&::-webkit-calendar-picker-indicator]:size-5 [&::-webkit-calendar-picker-indicator]:-translate-y-1/2 [&::-webkit-calendar-picker-indicator]:cursor-pointer [&::-webkit-calendar-picker-indicator]:opacity-0 pr-1.5 text-[13.5px]";

const HINT = <p className="px-0.5 pt-1.5 text-[12px] text-black/[.56]">Press ↵ to apply</p>;

export interface FilterValueEditorProps {
  field: FieldDef;
  op: FilterCondition["op"];
  value: FilterValue | undefined;
  options: FilterOption[];
  onChange: (value: FilterValue | undefined) => void;
  /** EDGEX-228: a text field with a suggestion source gets the shared suggestion box ([] = still loading). */
  suggestions?: SuggestGroup[];
}

export function FilterValueEditor({ field, op, value, options, onChange, suggestions }: FilterValueEditorProps) {
  if (NO_VALUE_OPS.has(op)) {
    const blank = op === "is_empty" ? "is blank" : op === "is_not_empty" ? "is not blank" : null;
    return (
      <p className="px-0.5 py-1 text-[13px] text-black/[.56]">
        {blank ? `Shows records where ${field.label} ${blank}.` : "No value needed."}
      </p>
    );
  }

  if (RELATIVE_DATE_OPS.has(op)) {
    const current = typeof value === "string" ? value : "7d";
    return (
      <div className="flex flex-wrap gap-1.5 p-1">
        {RELATIVE_DATE_PRESETS.map((preset) => (
          <button
            key={preset.value}
            type="button"
            onClick={() => onChange(preset.value)}
            className={`h-7 rounded-[8px] px-2.5 text-[12px] font-medium transition-colors ${
              current === preset.value ? "bg-ds-ink text-white" : "text-black/[.63] shadow-[inset_0_0_0_1px_rgba(0,0,0,.14)] hover:bg-black/[.04]"
            }`}
          >
            {preset.label}
          </button>
        ))}
      </div>
    );
  }

  if (field.type === "date") {
    const dateIcon = <CalendarBlankIcon />;
    if (op === "date_between") {
      const [from, to] = (Array.isArray(value) ? value : ["", ""]) as [string, string];
      return (
        <div>
          <div className="flex items-center gap-1.5">
            <ValueBox type="date" icon={dateIcon} className={DATE_BOX} aria-label="From" value={from} onChange={(e) => onChange([e.target.value, to])} />
            <span className="text-[12px] text-black/[.56]">and</span>
            <ValueBox type="date" icon={dateIcon} className={DATE_BOX} aria-label="To" value={to} onChange={(e) => onChange([from, e.target.value])} />
          </div>
          {HINT}
        </div>
      );
    }
    return (
      <div>
        <ValueBox type="date" icon={dateIcon} className={DATE_BOX} aria-label={`${field.label} date`} value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value)} />
        {HINT}
      </div>
    );
  }

  if (LIST_OPS.has(op)) {
    const current = (Array.isArray(value) ? value : []) as string[];
    // FilterOptionList only renders its "Clear" row once the first option is
    // selected (multiple && value.length > 0) — see filter-dropdown.tsx. That row
    // is ~45px tall, and appearing mid-interaction pushes FilterConditionEditor's
    // Apply button down by that same amount: the user checks an option, then
    // clicks where Apply used to be and hits nothing (ADVANCED-FILTERS-BRIEF
    // Phase 3 addendum — the "Apply bug" §2). Reserve the identical height with a
    // spacer whenever Clear ISN'T shown, so the transition never changes this
    // container's total height and Apply never moves under the cursor. Scoped to
    // this file only — filter-dropdown.tsx (shared with the legacy FilterMenu,
    // which has no Apply button to protect) stays untouched.
    const clearRowShown = current.length > 0;
    return (
      <div className="w-64">
        <FilterOptionList
          options={options}
          multiple
          value={current}
          onSelectSingle={() => {}}
          onSelectMulti={(v) => onChange(current.includes(v) ? current.filter((x) => x !== v) : [...current, v])}
          onClearMulti={() => onChange([])}
        />
        {!clearRowShown && <div className="h-[45px]" aria-hidden="true" />}
      </div>
    );
  }

  if (field.type === "select" || field.type === "uuid" || field.type === "relation") {
    // Single-value scalar ops (is/is_not) against an enumerable option list.
    return (
      <div className="w-64">
        <FilterOptionList
          options={options}
          multiple={false}
          value={typeof value === "string" ? value : ""}
          onSelectSingle={(v) => onChange(v)}
          onSelectMulti={() => {}}
        />
      </div>
    );
  }

  if (op === "between") {
    const [min, max] = (Array.isArray(value) ? value : [0, 0]) as [number, number];
    return (
      <div>
        <div className="flex items-center gap-1.5">
          <ValueBox type="number" placeholder="Min" aria-label="Min" value={min} onChange={(e) => onChange([Number(e.target.value), max])} />
          <span className="text-[12px] text-black/[.56]">and</span>
          <ValueBox type="number" placeholder="Max" aria-label="Max" value={max} onChange={(e) => onChange([min, Number(e.target.value)])} />
        </div>
        {HINT}
      </div>
    );
  }

  if (field.type === "number") {
    return (
      <div>
        <ValueBox type="number" placeholder="e.g. 3.2" aria-label={`${field.label} value`} value={typeof value === "number" ? value : ""} onChange={(e) => onChange(Number(e.target.value))} />
        {HINT}
      </div>
    );
  }

  // text (is/is_not/contains/not_contains/starts_with/ends_with)
  if (suggestions) {
    return (
      <div>
        <SuggestInput
          autoFocus
          icon="search"
          aria-label={`${field.label} value`}
          inputClassName={cn(FIELD_BOX, "border-0 pl-8 shadow-[0_0_0_.5px_rgba(0,0,0,.14),0_1px_2px_rgba(0,0,0,.05)] focus-visible:ring-0")}
          value={typeof value === "string" ? value : ""}
          onChange={(v) => onChange(v)}
          groups={suggestions}
          placeholder="Type to search…"
          emptyText="No matches. Apply still searches for what you typed."
        />
        {HINT}
      </div>
    );
  }
  return (
    <div>
      <ValueBox
        type="text"
        autoFocus
        icon={<MagnifyingGlassIcon />}
        aria-label={`${field.label} value`}
        value={typeof value === "string" ? value : ""}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Value…"
      />
      {HINT}
    </div>
  );
}
