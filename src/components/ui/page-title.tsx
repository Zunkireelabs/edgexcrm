import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Page title: 18px semibold, the same as the record name on the lead page (EDGEX-199).
 * `count` (EDGEX-211 step 4) is the little grey number pill right after the title on list pages ("Classes 4"); pass it only when
 * the page already knows the number. No icon before a page title.
 */
export function PageTitle({
  children, description, actions, count, className,
}: { children: ReactNode; description?: ReactNode; actions?: ReactNode; count?: ReactNode; className?: string }) {
  return (
    <div data-look="v2" className={cn("flex flex-wrap items-center justify-between gap-x-4 gap-y-2", className)}>
      <div className="min-w-0">
        {count === undefined || count === null || count === "" ? (
          <h1 className="m-0 text-[18px] font-semibold leading-6 tracking-[-.01em] text-[#101112]">{children}</h1>
        ) : (
          <div className="flex items-center gap-2.5">
            <h1 className="m-0 text-[18px] font-semibold leading-6 tracking-[-.01em] text-[#101112]">{children}</h1>
            <span data-testid="page-title-count" className="rounded-full bg-[#f6f7f9] px-2 py-0.5 text-[12px] leading-4 text-[#6b6f76] tabular-nums">{count}</span>
          </div>
        )}
        {description && <p className="m-0 mt-0.5 text-[13px] leading-[18px] text-black/50">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}
