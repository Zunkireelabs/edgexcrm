"use client";

import type { ReactNode } from "react";
import { ToggleGroup } from "radix-ui";
import { cn } from "@/lib/utils";

/**
 * View switch (EDGEX-211 step 5): the SAME data shown another way (Board / List). Grey segmented, same look as Applications.
 * Radix ToggleGroup gives role=radiogroup + arrow keys; clicking the active item never deselects.
 */
export const VIEW_SWITCH = "inline-flex w-fit rounded-ds-sm bg-ds-hover p-0.5 gap-0.5";
export const VIEW_SWITCH_ITEM =
  "inline-flex h-[26px] min-w-7 items-center justify-center gap-1.5 rounded-[6px] px-2 text-sm font-medium text-ds-muted transition-colors outline-none hover:text-ds-ink focus-visible:ring-1 focus-visible:ring-ds-ghost";
export const VIEW_SWITCH_ON = "bg-ds-surface text-ds-ink shadow-[0_1px_2px_rgba(0,0,0,.06),inset_0_0_0_1px_var(--ds-border)]";

export interface ViewSwitchItem { value: string; label: ReactNode; icon?: ReactNode }

export function ViewSwitch({ items, value, onValueChange, "aria-label": ariaLabel, className }: {
  items: ViewSwitchItem[]; value: string; onValueChange: (value: string) => void; "aria-label": string; className?: string;
}) {
  return (
    <ToggleGroup.Root
      data-look="v2"
      type="single"
      aria-label={ariaLabel}
      value={value}
      onValueChange={(v) => { if (v !== "") onValueChange(v); }}
      className={cn(VIEW_SWITCH, className)}
    >
      {items.map((it) => (
        <ToggleGroup.Item key={it.value} value={it.value} className={cn(VIEW_SWITCH_ITEM, it.value === value && VIEW_SWITCH_ON)}>
          {it.icon}
          {it.label}
        </ToggleGroup.Item>
      ))}
    </ToggleGroup.Root>
  );
}
