"use client";

import { CaretLeftIcon, CaretRightIcon } from "@/components/icons";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const NAV =
  "inline-flex size-7 items-center justify-center rounded-ds-xs text-ds-muted transition-colors hover:bg-ds-hover hover:text-ds-ink disabled:pointer-events-none disabled:opacity-40 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ds-ghost";

export function GridPagination({
  total,
  start,
  end,
  page,
  totalPages,
  pageSize,
  onPage,
  onPageSize,
  sizes = [10, 25, 50, 100],
  testId = "leads-showing",
}: {
  total: number;
  /** 0-based index of the first row on this page. */
  start: number;
  /** Exclusive end index. */
  end: number;
  page: number;
  totalPages: number;
  pageSize: number;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
  /** "Rows per page" choices (Leads: 10/25/50/100; Applications List: 25/50/100). */
  sizes?: readonly number[];
  testId?: string;
}) {
  return (
    // EDGEX-227: one footer for Leads and the Applications List (12px each side; the 16px Applications variant is gone).
    <div className="flex h-12 shrink-0 items-center justify-between border-t border-ds-border bg-ds-surface px-3 text-sm font-medium text-ds-muted">
      <span className="tabular-nums" data-testid={testId}>
        {total === 0 ? "Showing 0 of 0" : `Showing ${(start + 1).toLocaleString()}–${end.toLocaleString()} of ${total.toLocaleString()}`}
      </span>
      <div className="flex items-center gap-4">
        <label className="flex items-center gap-2">
          Rows per page
          <Select value={String(pageSize)} onValueChange={(v) => onPageSize(Number(v))}>
            <SelectTrigger aria-label="Rows per page" size="sm" className="w-auto min-w-[64px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {sizes.map((n) => (
                <SelectItem key={n} value={String(n)}>
                  {n}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </label>
        <div className="flex items-center gap-1">
          <button type="button" className={NAV} disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page">
            <CaretLeftIcon className="size-4" />
          </button>
          <span className="px-1 tabular-nums">
            Page {page} of {totalPages || 1}
          </span>
          <button type="button" className={NAV} disabled={page >= totalPages} onClick={() => onPage(page + 1)} aria-label="Next page">
            <CaretRightIcon className="size-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
