import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The one page edge (EDGEX-211 step 4b). The dashboard shell already pads every page, so a page adds NO padding of its own:
 * content starts at the same left, right and top as Applications. This only stacks the blocks with the standard gap.
 */
export function PageContainer({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex flex-col gap-6", className)}>{children}</div>;
}
