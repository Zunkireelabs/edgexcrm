"use client";

// Operator switch (EDGEX-236, affectUI-style segmented control). Options still come strictly from
// operatorsForField(), never a hand-maintained list, so the UI can never offer an operator the
// compiler would 422. At most 4 operators are shown for a field's type; the rest sit behind "More".

import { useRef, useState, type KeyboardEvent } from "react";
import { CaretDownIcon, CheckIcon } from "@/components/icons";
import { cn } from "@/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { FieldDef, FilterFieldType, FilterOperator } from "@/lib/filters/types";
import { operatorsForField } from "@/lib/filters/operators";
import { ITEM, POP, SEG_OPT, SEG_OPT_ON, SEG_TRACK } from "./toolbar/tokens";
import { OPERATOR_LABELS } from "./condition-defaults";

/** The four operators shown up front per field type, in this order (only ids the field allows). */
const PRIMARY: Partial<Record<FilterFieldType, FilterOperator[]>> = {
  text: ["contains", "is", "is_not", "is_empty"],
  date: ["on", "before", "after", "date_between"],
  number: ["is", "gt", "lt", "between"],
};

const NUMBER_SHORT: Partial<Record<FilterOperator, string>> = { is: "=", is_not: "≠", gt: ">", gte: "≥", lt: "<", lte: "≤" };

function labelFor(field: FieldDef, op: FilterOperator): string {
  if (field.type === "number" && NUMBER_SHORT[op]) return NUMBER_SHORT[op] as string;
  return OPERATOR_LABELS[op];
}

/** Split a field's allowed operators into the (≤4) visible ones and the "More" rest. */
export function splitOperators(field: FieldDef): { primary: FilterOperator[]; more: FilterOperator[] } {
  const all = operatorsForField(field);
  const wanted = PRIMARY[field.type];
  const primary = (wanted ? wanted.filter((op) => all.includes(op)) : all).slice(0, 4);
  return { primary, more: all.filter((op) => !primary.includes(op)) };
}

export interface FilterOperatorPickerProps {
  field: FieldDef;
  value: FilterOperator;
  onChange: (op: FilterOperator) => void;
}

export function FilterOperatorPicker({ field, value, onChange }: FilterOperatorPickerProps) {
  const { primary, more } = splitOperators(field);
  const groupRef = useRef<HTMLDivElement>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreActive = more.includes(value);
  const all = [...primary, ...(moreActive ? [value] : [])];

  function onKeyDown(e: KeyboardEvent) {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    e.preventDefault();
    const i = all.indexOf(value);
    const next = all[(i + (e.key === "ArrowRight" ? 1 : all.length - 1)) % all.length];
    onChange(next);
    requestAnimationFrame(() => groupRef.current?.querySelector<HTMLElement>('[aria-checked="true"]')?.focus());
  }

  return (
    <div ref={groupRef} role="radiogroup" aria-label="Operator" data-testid="filter-operator" className={SEG_TRACK} onKeyDown={onKeyDown}>
      {primary.map((op) => {
        const on = value === op;
        return (
          <button
            key={op}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={on || (!moreActive && op === primary[0] && !primary.includes(value)) ? 0 : -1}
            onClick={() => onChange(op)}
            className={cn(SEG_OPT, on && SEG_OPT_ON)}
          >
            {labelFor(field, op)}
          </button>
        );
      })}
      {more.length > 0 && (
        <Popover open={moreOpen} onOpenChange={setMoreOpen}>
          <PopoverTrigger asChild>
            <button
              type="button"
              role={moreActive ? "radio" : undefined}
              aria-checked={moreActive ? true : undefined}
              aria-haspopup="menu"
              aria-label={moreActive ? undefined : "More operators"}
              tabIndex={moreActive ? 0 : -1}
              data-testid="filter-operator-more"
              className={cn(SEG_OPT, moreActive && SEG_OPT_ON)}
            >
              {moreActive ? labelFor(field, value) : "More"}
              <CaretDownIcon className="size-3 opacity-60" />
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" sideOffset={4} className={cn(POP, "w-48")}>
            <div role="menu" aria-label="More operators">
              {more.map((op) => (
                <button
                  key={op}
                  type="button"
                  role="menuitem"
                  className={ITEM}
                  onClick={() => {
                    onChange(op);
                    setMoreOpen(false);
                  }}
                >
                  {labelFor(field, op)}
                  {value === op && <CheckIcon className="ml-auto size-4 text-black/[.56]" />}
                </button>
              ))}
            </div>
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}
