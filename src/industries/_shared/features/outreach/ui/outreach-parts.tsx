"use client";

// What the three Outreach tabs share: the list pieces and the first-time page.
import { TrayIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { ListLoading, LoadFailed, Pill, ROUNDED_ROWS } from "@/components/ui/list-states";

export { ListLoading, LoadFailed, Pill, ROUNDED_ROWS as OUTREACH_BOX };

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
