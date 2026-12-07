"use client";

// The Board | List segmented control, shared by /applications and /leads (EDGEX-216 step A). Extracted from the
// Applications toolbar with NO change to its markup, classes, aria or test ids, so other pages can adopt it later.
//
//   <ViewToggle value="board" onChange={...} className="max-md:hidden" />            desktop: icon + label buttons
//   <ViewToggle value="board" onChange={...} compact />                              phone: icon-only buttons
//
// Test ids: desktop `view-board` / `view-list`, compact `view-board-phone` / `view-list-phone`.

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export type ViewMode = "board" | "list";

const SEG = "inline-flex rounded-ds-sm bg-ds-hover p-0.5 gap-0.5";
const SEG_BTN =
  "inline-flex h-[26px] min-w-7 items-center justify-center gap-1.5 rounded-[6px] px-2 text-sm font-medium text-ds-muted transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ds-ghost";
const SEG_ON = "bg-ds-surface text-ds-ink shadow-[0_1px_2px_rgba(0,0,0,.06),inset_0_0_0_1px_var(--ds-border)]";

const BOARD_ICON = <><rect x="3" y="4" width="5" height="16" rx="1.5" /><rect x="10" y="4" width="5" height="11" rx="1.5" /><rect x="17" y="4" width="4" height="7" rx="1.5" /></>;
const LIST_ICON = <path d="M4 6h16M4 12h16M4 18h16" />;

function Svg({ children }: { children: ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" className="size-4" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {children}
    </svg>
  );
}

/** Phone Board/List toggle (mockup `.seg`): icon-only 34x28 buttons. */
function PhoneViewToggle({ view, onView }: { view: ViewMode; onView: (v: ViewMode) => void }) {
  const btn = (v: ViewMode, label: string, icon: ReactNode) => (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={view === v}
      data-testid={`view-${v}-phone`}
      onClick={() => onView(v)}
      className={cn(
        "inline-flex h-7 w-[34px] items-center justify-center rounded-[8px] text-ds-muted transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ds-ghost",
        view === v && "bg-ds-surface text-ds-ink shadow-[0_1px_2px_rgba(0,0,0,.06),0_0_0_1px_rgba(0,0,0,.06)]",
      )}
    >
      <svg viewBox="0 0 24 24" className="size-[15px]" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        {icon}
      </svg>
    </button>
  );
  return (
    <span role="group" aria-label="View" className="inline-flex gap-0.5 rounded-[10px] bg-ds-hover p-0.5">
      {btn("board", "Board", BOARD_ICON)}
      {btn("list", "List", LIST_ICON)}
    </span>
  );
}

export function ViewToggle({
  value,
  onChange,
  compact = false,
  className,
}: {
  value: ViewMode;
  onChange: (v: ViewMode) => void;
  /** Phone variant: icon-only buttons. */
  compact?: boolean;
  /** Desktop variant only: extra classes on the group (Applications passes "max-md:hidden"). */
  className?: string;
}) {
  if (compact) return <PhoneViewToggle view={value} onView={onChange} />;
  return (
    <span className={cn(SEG, className)} role="group" aria-label="View">
      <button type="button" aria-pressed={value === "board"} data-testid="view-board" onClick={() => onChange("board")} className={cn(SEG_BTN, value === "board" && SEG_ON)}>
        <Svg>{BOARD_ICON}</Svg>
        Board
      </button>
      <button type="button" aria-pressed={value === "list"} data-testid="view-list" onClick={() => onChange("list")} className={cn(SEG_BTN, value === "list" && SEG_ON)}>
        <Svg>{LIST_ICON}</Svg>
        List
      </button>
    </span>
  );
}
