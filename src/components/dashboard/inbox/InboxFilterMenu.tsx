"use client";

import { useState, type ReactNode } from "react";
import { CaretDownIcon, FunnelSimpleIcon } from "@/components/icons";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";

export type AssigneeFilter = "all" | "mine" | "unassigned";

export interface InboxFilterChannel {
  id: string;
  label: string;
}

interface InboxFilterMenuProps {
  assignee: AssigneeFilter;
  onAssignee: (v: AssigneeFilter) => void;
  /** Channels the person may see. The Channel group is hidden when there is only one. */
  channels: InboxFilterChannel[];
  channel: string | "all";
  onChannel: (v: string | "all") => void;
  onClearAll: () => void;
  /** How many filters are on (the black number on the button). */
  activeCount: number;
}

/**
 * EDGEX-218: the Inbox "Filter" button and its menu. One choice per group (the list API takes one value each); picking the
 * chosen option again turns it off. Built on the shared Popover + Checkbox (not the deprecated ui/filter-menu).
 */
export function InboxFilterMenu({ assignee, onAssignee, channels, channel, onChannel, onClearAll, activeCount }: InboxFilterMenuProps) {
  const [open, setOpen] = useState(false);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className={cn(
            "flex h-8 shrink-0 items-center gap-1.5 rounded-ds-sm border border-ds-border bg-ds-surface px-2.5 text-[13px] font-medium text-ds-ink hover:bg-ds-hover/50",
            open && "bg-ds-hover/50",
          )}
        >
          <FunnelSimpleIcon aria-hidden className="size-3.5 text-ds-muted" />
          Filter
          {activeCount > 0 && (
            <span data-testid="filter-count" className="rounded-[4px] bg-ds-ink px-[5px] text-[11px] leading-4 text-white tabular-nums">
              {activeCount}
            </span>
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" aria-label="Filters" className="w-[280px] p-0">
        <div className="flex items-center px-3.5 pt-3 pb-2">
          <span className="text-[13px] font-semibold text-ds-ink">Filters</span>
          {activeCount > 0 && (
            <button type="button" onClick={onClearAll} className="ml-auto text-[12px] text-ds-muted hover:text-ds-ink">
              Clear all
            </button>
          )}
        </div>

        <FilterGroup title="Assigned to" optionCount={2} picked={assignee !== "all"}>
          <Option label="Me" checked={assignee === "mine"} onToggle={(on) => onAssignee(on ? "mine" : "all")} />
          <Option label="Unassigned" checked={assignee === "unassigned"} onToggle={(on) => onAssignee(on ? "unassigned" : "all")} />
        </FilterGroup>

        {channels.length > 1 && (
          <FilterGroup title="Channel" optionCount={channels.length} picked={channel !== "all"}>
            {channels.map((ch) => (
              <Option key={ch.id} label={ch.label} checked={channel === ch.id} onToggle={(on) => onChannel(on ? ch.id : "all")} />
            ))}
          </FilterGroup>
        )}
      </PopoverContent>
    </Popover>
  );
}

function FilterGroup({ title, optionCount, picked, children }: { title: string; optionCount: number; picked: boolean; children: ReactNode }) {
  const [expanded, setExpanded] = useState(true);
  return (
    <div className="border-t border-ds-divider" data-filter-group={title}>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
        className="flex w-full items-center gap-2 px-3.5 py-2.5 text-left text-[13px] font-medium text-ds-ink"
      >
        <CaretDownIcon aria-hidden className={cn("size-3 text-ds-muted transition-transform", !expanded && "-rotate-90")} />
        {title}
        <span className="font-normal text-ds-faint">{optionCount}</span>
        {picked && <span className="ml-auto text-[12px] font-normal text-ds-muted">1 filter</span>}
      </button>
      {/* Looks like checkboxes (as the design), but only one can be on: say so to screen readers */}
      {expanded && (
        <div role="group" aria-label={`${title} (pick one)`} className="pr-2 pb-2 pl-[30px]">
          {children}
        </div>
      )}
    </div>
  );
}

function Option({ label, checked, onToggle }: { label: string; checked: boolean; onToggle: (on: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-center gap-2.5 rounded-ds-xs p-1.5 text-[13px] text-ds-ink hover:bg-ds-hover">
      <Checkbox checked={checked} onCheckedChange={(v) => onToggle(v === true)} />
      {label}
    </label>
  );
}
