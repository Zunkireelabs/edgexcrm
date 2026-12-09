"use client";

import { UserMinusIcon } from "@/components/icons";
import { FORMER_COUNSELLOR_LABEL, FORMER_COUNSELLOR_TITLE } from "../lib/card-metrics";

/**
 * EDGEX-230: the counsellor on this application has left the team. Muted user icon + "Former team member"
 * (same 18px circle as "Set assignee"), with a tooltip that says what to do. Used by the board card, the list
 * cell and the phone list row, so the three cannot drift.
 */
export function FormerCounsellor({ className = "gap-2", textClassName = "text-[rgba(0,0,0,.42)]" }: { className?: string; textClassName?: string }) {
  return (
    <span data-testid="former-counsellor" title={FORMER_COUNSELLOR_TITLE} className={`inline-flex min-w-0 items-center ${className}`}>
      <span className="inline-flex size-[18px] shrink-0 items-center justify-center rounded-full bg-[#f6f7f9] text-[#9a9ea5]">
        <UserMinusIcon className="size-[11px]" aria-hidden />
      </span>
      <span className={`truncate ${textClassName}`}>{FORMER_COUNSELLOR_LABEL}</span>
    </span>
  );
}
