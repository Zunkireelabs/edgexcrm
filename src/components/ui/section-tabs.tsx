"use client";

import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Section tabs (EDGEX-211 step 5): move between PARTS of a page. Text + optional count, underline on the active one.
 * Same look as the Leads view tabs. The class constants are exported so the Radix `TabsList variant="section"` wears the exact same look.
 */
export const SECTION_TAB_LIST = "flex items-center border-b border-ds-border";
export const SECTION_TAB =
  "relative flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap px-2.5 text-sm font-medium text-ds-muted transition-colors hover:text-ds-ink focus-visible:outline-none focus-visible:text-ds-ink";
export const SECTION_TAB_ACTIVE = "text-ds-ink after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded-full after:bg-ds-ink";
export const SECTION_TAB_COUNT = "rounded-full bg-ds-hover px-1.5 text-[11px] font-semibold leading-[18px] tabular-nums text-ds-muted";

export interface SectionTabItem { value: string; label: ReactNode; count?: number }

export function SectionTabs({ items, value, onValueChange, "aria-label": ariaLabel, className }: {
  items: SectionTabItem[]; value: string; onValueChange: (value: string) => void; "aria-label": string; className?: string;
}) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  function onKeyDown(e: KeyboardEvent, i: number) {
    let next = -1;
    if (e.key === "ArrowRight") next = (i + 1) % items.length;
    else if (e.key === "ArrowLeft") next = (i - 1 + items.length) % items.length;
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = items.length - 1;
    if (next < 0) return;
    e.preventDefault();
    onValueChange(items[next].value);
    refs.current[next]?.focus();
  }
  return (
    <div data-look="v2" role="tablist" aria-label={ariaLabel} className={cn(SECTION_TAB_LIST, className)}>
      {items.map((it, i) => {
        const active = it.value === value;
        return (
          <button
            key={it.value}
            ref={(el) => { refs.current[i] = el; }}
            type="button"
            role="tab"
            aria-selected={active}
            tabIndex={active ? 0 : -1}
            onClick={() => onValueChange(it.value)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={cn(SECTION_TAB, active && SECTION_TAB_ACTIVE)}
          >
            {it.label}
            {typeof it.count === "number" && <span className={SECTION_TAB_COUNT}>{it.count.toLocaleString()}</span>}
          </button>
        );
      })}
    </div>
  );
}
