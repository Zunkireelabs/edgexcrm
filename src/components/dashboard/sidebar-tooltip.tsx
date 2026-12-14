"use client";

import type { ReactNode } from "react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

interface SidebarTipProps {
  label: string;
  /** Pass the collapsed flag — when false the children render untouched (no tooltip, no extra cost). */
  enabled?: boolean;
  children: ReactNode;
}

/**
 * Instant label tooltip for icon-only sidebar items. Needs a `TooltipProvider` above it (the sidebar mounts one with
 * `delayDuration={0}`), so the label starts on the first hover frame and moving between icons never re-waits. It
 * eases in over 140ms: a fade plus a 2px slide from the left, no zoom (EDGEX-253; no added delay).
 * `z-[100]` keeps the label above any page content (dashboard cards, charts) it overlaps.
 * Replaces the native `title=` attribute, which lags ~0.5–1.5 s and doesn't show on keyboard focus.
 */
export function SidebarTip({ label, enabled = true, children }: SidebarTipProps) {
  if (!enabled) return <>{children}</>;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent side="right" sideOffset={8} className="z-[100] !zoom-in-100 data-[side=right]:!slide-in-from-left-0.5 data-[state=closed]:!zoom-out-100 duration-[140ms] ease-[var(--ease-soft)] motion-reduce:animate-none">
        {label}
      </TooltipContent>
    </Tooltip>
  );
}
