"use client";

// Small pieces the Grow list pages share (EDGEX-321): the status pill, loading and "couldn't load".
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

/** Put on a raised ListBox so row hovers follow its corners. */
export const ROUNDED_ROWS = "[&>*:first-child]:rounded-t-[14px] [&>*:last-child]:rounded-b-[14px]";

export function Pill({ tone = "neutral", children }: { tone?: "neutral" | "red" | "blue" | "green"; children: React.ReactNode }) {
  const look = {
    neutral: "bg-[#f0f0f1] text-[#4b4f55]",
    red: "bg-[#fdecea] text-[#a3271b]",
    blue: "bg-[#e8f1f9] text-[#1b5c93]",
    green: "bg-[#e7f5ec] text-[#1d6b3a]",
  }[tone];
  return <span className={`shrink-0 rounded-full px-2.5 py-px text-xs ${look}`}>{children}</span>;
}

export function ListLoading() {
  return (
    <div role="status" aria-label="Loading" className="divide-y rounded-[14px] border">
      {Array.from({ length: 4 }, (_, i) => (
        <div key={i} className="px-4 py-4">
          <Skeleton className="h-3 w-2/5" />
          <Skeleton className="mt-2 h-2.5 w-3/5" />
        </div>
      ))}
    </div>
  );
}

export function LoadFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-center gap-3 rounded-[14px] border px-4 py-8 text-sm">
      Couldn&apos;t load this list.
      <Button size="sm" variant="outline" onClick={onRetry}>Try again</Button>
    </div>
  );
}
