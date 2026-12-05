import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Page title: 18px semibold, the same as the record name on the lead page (EDGEX-199). */
export function PageTitle({
  children, description, actions, className,
}: { children: ReactNode; description?: ReactNode; actions?: ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-wrap items-center justify-between gap-x-4 gap-y-2", className)}>
      <div className="min-w-0">
        <h1 className="m-0 text-[18px] font-semibold leading-6 tracking-[-.01em] text-[#101112]">{children}</h1>
        {description && <p className="m-0 mt-0.5 text-[13px] leading-[18px] text-black/50">{description}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
    </div>
  );
}
