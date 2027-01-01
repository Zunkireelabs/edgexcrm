"use client";

import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * One number tile (EDGEX-211 step 6a): small grey label, big number, optional small line under it. Same look as the Pulse tiles.
 * No icon box, no capital labels. `trailing` sits top-right (a change figure), `aside` right of the number (a sparkline).
 * With `onClick` the whole tile is a button.
 */
export function StatTile({ label, value, note, trailing, aside, onClick, title, className, "data-testid": testId }: {
  label: ReactNode; value: ReactNode; note?: ReactNode; trailing?: ReactNode; aside?: ReactNode; onClick?: () => void; title?: string; className?: string; "data-testid"?: string;
}) {
  const body = (
    <>
      <div className="flex items-center justify-between gap-2 group-data-[raised]/stats:@max-[640px]/statbox:shrink-0">
        <span className="text-[12.5px] font-medium leading-4 text-[#6b6f76]">{label}</span>
        {trailing}
      </div>
      <div className="mt-1.5 flex items-end justify-between gap-2 group-data-[raised]/stats:@max-[640px]/statbox:mt-0 group-data-[raised]/stats:@max-[640px]/statbox:min-w-0">
        <span className="text-[30px] font-semibold leading-none tracking-[-.02em] text-[#101112] tabular-nums group-data-[raised]/stats:text-[26px] group-data-[raised]/stats:leading-tight group-data-[raised]/stats:@max-[640px]/statbox:text-right group-data-[raised]/stats:@max-[640px]/statbox:text-[14px] group-data-[raised]/stats:@max-[640px]/statbox:tracking-normal">{value}</span>
        {aside ? <span className="shrink-0 group-data-[raised]/stats:@max-[640px]/statbox:hidden">{aside}</span> : null}
      </div>
      {note ? <div className="mt-2 text-[12px] leading-4 text-black/45 group-data-[raised]/stats:@max-[640px]/statbox:hidden">{note}</div> : null}
    </>
  );
  const cls = cn("block min-w-0 bg-white px-[18px] py-4 text-left group-data-[raised]/stats:rounded-[12px] group-data-[raised]/stats:px-4 group-data-[raised]/stats:py-3 group-data-[raised]/stats:shadow-[0_0_0_1px_rgba(0,0,0,.05),0_1px_2px_rgba(16,17,18,.05)] group-data-[raised]/stats:@max-[640px]/statbox:flex group-data-[raised]/stats:@max-[640px]/statbox:items-center group-data-[raised]/stats:@max-[640px]/statbox:justify-between group-data-[raised]/stats:@max-[640px]/statbox:gap-3 group-data-[raised]/stats:@max-[640px]/statbox:rounded-none group-data-[raised]/stats:@max-[640px]/statbox:py-2 group-data-[raised]/stats:@max-[640px]/statbox:shadow-none", onClick && "cursor-pointer outline-none transition-colors hover:bg-[#fbfbfb] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#266df0]/50", className);
  return onClick ? (
    <button type="button" data-look="v2" onClick={onClick} title={title} data-testid={testId} className={cls}>{body}</button>
  ) : (
    <div data-look="v2" title={title} data-testid={testId} className={cls}>{body}</div>
  );
}

/**
 * A joined strip of tiles: one rounded box with hairline dividers; wraps to two columns on small screens.
 * `raised` (the Grow list pages, EDGEX-321): separate white tiles on a grey tray; on a phone one line each.
 */
export function StatTileRow({ children, columns, raised, className }: { children: ReactNode; columns?: 2 | 3 | 4 | 5; raised?: boolean; className?: string }) {
  const cols = columns === 2 ? "md:grid-cols-2" : columns === 3 ? "md:grid-cols-3" : columns === 5 ? "md:grid-cols-5" : "md:grid-cols-4";
  if (raised) {
    const wide = columns === 2 ? "@min-[641px]/statbox:grid-cols-2" : columns === 3 ? "@min-[641px]/statbox:grid-cols-3" : "@min-[641px]/statbox:grid-cols-4";
    return (
      <div data-look="v2" className={cn("@container/statbox", className)}>
        <div data-raised="" className={cn("group/stats grid grid-cols-1 gap-px overflow-hidden rounded-[16px] bg-[#f6f6f7] p-1 @min-[641px]/statbox:gap-1", wide)}>{children}</div>
      </div>
    );
  }
  return <div data-look="v2" className={cn("grid grid-cols-2 gap-px overflow-hidden rounded-[12px] border border-[#eeeff1] bg-[#eeeff1]", cols, className)}>{children}</div>;
}
