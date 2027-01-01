import type { ReactNode } from "react";
import { CheckIcon } from "@/components/icons";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

/** One numbered step: open when current, a one-line summary once done. */
export function Step({ n, title, state, open = state === "now", summary, action, children }: {
  n: number; title: string; state: "done" | "now" | "later"; open?: boolean; summary?: ReactNode; action?: ReactNode; children?: ReactNode;
}) {
  return (
    <section aria-current={state === "now" ? "step" : undefined} className="rounded-[14px] border border-ds-border bg-ds-surface px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className={cn(
          "flex size-6 shrink-0 items-center justify-center rounded-full text-[12px] font-semibold",
          state === "now" ? "bg-ds-ink text-white" : state === "done" ? "bg-green-100 text-green-800" : "bg-ds-hover text-ds-faint",
        )}>
          {state === "done" ? <CheckIcon aria-hidden className="size-3.5" /> : n}
        </span>
        <h2 className={cn("m-0 text-[14px] font-semibold", state === "later" ? "text-ds-faint" : "text-ds-ink")}>{title}</h2>
        {state === "done" && summary && <span className="min-w-0 flex-1 text-[13px] text-ds-muted max-sm:order-last max-sm:basis-full max-sm:pl-9 sm:truncate">{summary}</span>}
        {action && <span className="ml-auto">{action}</span>}
      </div>
      {open && children && <div className="mt-3">{children}</div>}
    </section>
  );
}

/** A table that becomes one card per row on a phone, each cell with its column name. */
export function RowsTable({ head, rows }: { head: string[]; rows: { key: string; cells: ReactNode[] }[] }) {
  return (
    <Table look="v2" className="max-sm:block">
      <TableHeader className="max-sm:hidden">
        <TableRow>{head.map((h) => <TableHead key={h}>{h}</TableHead>)}</TableRow>
      </TableHeader>
      <TableBody className="max-sm:block">
        {rows.map((row) => (
          <TableRow key={row.key} className="max-sm:block max-sm:py-2">
            {row.cells.map((cell, i) => (
              <TableCell key={head[i]} data-label={head[i]} className="max-sm:flex max-sm:h-auto max-sm:items-center max-sm:justify-between max-sm:gap-3 max-sm:whitespace-normal max-sm:border-0 max-sm:py-0.5 max-sm:before:shrink-0 max-sm:before:text-ds-faint max-sm:before:content-[attr(data-label)]">
                <span className="min-w-0 [overflow-wrap:anywhere]">{cell}</span>
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
