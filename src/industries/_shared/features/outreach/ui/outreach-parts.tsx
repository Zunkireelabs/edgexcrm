"use client";

// Small pieces the three Outreach tabs share: loading, "couldn't load" and the first-time page.
import { TrayIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";

export const OUTREACH_BOX = "[&>*:first-child]:rounded-t-[14px] [&>*:last-child]:rounded-b-[14px]";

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

/** A tab with nothing in it yet: what a message plan is, in three steps. */
export function OutreachEmpty({ title, onNew }: { title: string; onNew?: () => void }) {
  return (
    <div data-look="v2" className="flex flex-col items-center rounded-[14px] px-6 py-10 text-center shadow-[inset_0_0_0_1px_#eeeff1]">
      <span aria-hidden className="mb-3 inline-flex size-10 items-center justify-center rounded-full bg-[#f6f7f9] text-[#6b6f76]">
        <TrayIcon className="size-5" />
      </span>
      <h3 className="text-sm font-medium">{title}</h3>
      <ol className="mt-3 list-decimal pl-5 text-left text-[13px] text-muted-foreground">
        <li>Write a few messages</li>
        <li>Choose the days between them</li>
        <li>Add people</li>
      </ol>
      {onNew && <Button size="sm" className="mt-4" onClick={onNew}>New message plan</Button>}
    </div>
  );
}
