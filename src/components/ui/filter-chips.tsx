"use client";

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Filter chips (EDGEX-211 step 5): narrow a LIST. Small round chips, the selected one filled black, optional count.
 * Plain buttons with aria-pressed, so each chip is one Tab stop.
 */
export const FILTER_CHIP =
  "inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-full border border-ds-border bg-ds-surface px-3 text-[12.5px] font-medium text-ds-text outline-none transition-colors hover:bg-ds-hover focus-visible:ring-2 focus-visible:ring-ds-accent/50";
export const FILTER_CHIP_ON = "border-ds-ink bg-ds-ink text-white hover:bg-ds-ink";

export interface FilterChipItem { value: string; label: ReactNode; count?: number }

export function FilterChips({ items, value, onValueChange, "aria-label": ariaLabel, className }: {
  items: FilterChipItem[]; value: string; onValueChange: (value: string) => void; "aria-label": string; className?: string;
}) {
  return (
    <div data-look="v2" role="group" aria-label={ariaLabel} className={cn("flex flex-wrap gap-1.5", className)}>
      {items.map((it) => {
        const on = it.value === value;
        return (
          <button key={it.value} type="button" aria-pressed={on} onClick={() => onValueChange(it.value)} className={cn(FILTER_CHIP, on && FILTER_CHIP_ON)}>
            {it.label}
            {typeof it.count === "number" && <span className={cn("tabular-nums font-medium", on ? "text-white/60" : "text-ds-faint")}>{it.count}</span>}
          </button>
        );
      })}
    </div>
  );
}
