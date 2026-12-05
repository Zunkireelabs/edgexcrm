import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Sentence-case section heading: 14px medium grey (EDGEX-199). `right` sits on the same row. */
export function SectionHeading({
  children, as: Tag = "h3", right, className,
}: { children: ReactNode; as?: "h2" | "h3"; right?: ReactNode; className?: string }) {
  const heading = <Tag className={cn("m-0 text-[14px] font-medium leading-5 text-black/[.63]", !right && className)}>{children}</Tag>;
  if (!right) return heading;
  return (
    <div className={cn("flex h-9 items-center px-1", className)}>
      {heading}
      <span className="ml-auto">{right}</span>
    </div>
  );
}
