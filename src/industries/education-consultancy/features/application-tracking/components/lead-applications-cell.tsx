"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Badge } from "@/components/ui/badge";
import { TruncatedText } from "@/components/ui/truncated-text";
import { formatMonthYear } from "@/lib/date";
import { StatusBadge } from "./status-badge";
import type { LeadApplicationSummary } from "../lib/lead-application-summaries";

// EDGEX-216: the "Applications" cell on the Leads list.
//   applications === undefined  -> not an education table / nothing to show: "—"
//   applications === null       -> still loading: a muted "…" (never claims "None" before we know)
//   error                       -> "—"
//   []                          -> "None"
//   [..]                        -> count chip + first 2 universities + "+N"; click or hover opens the list.

const HOVER_OPEN_MS = 150;
const HOVER_CLOSE_MS = 200;
const MAX_TAGS = 2;

/** The intake text for one application: its term, else the start date as "Feb 2027", else "Intake not set". */
export function intakeLabel(a: Pick<LeadApplicationSummary, "intake_term" | "intake_start_date">): string {
  const term = a.intake_term?.trim();
  if (term) return term;
  const fromDate = formatMonthYear(a.intake_start_date);
  return fromDate === "—" ? "Intake not set" : fromDate;
}

export function LeadApplicationsCell({
  applications,
  error = false,
  studentName,
}: {
  applications: LeadApplicationSummary[] | null | undefined;
  error?: boolean;
  studentName: string;
}) {
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clear = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };
  useEffect(() => clear, []);
  const later = (to: boolean, ms: number) => {
    clear();
    timer.current = setTimeout(() => setOpen(to), ms);
  };

  if (error || applications === undefined) return <span className="text-ds-faint">—</span>;
  if (applications === null) return <span className="text-ds-faint" aria-label="Loading applications" data-testid="applications-loading">…</span>;
  if (applications.length === 0) return <span className="text-ds-faint">None</span>;

  const n = applications.length;
  const label = `${n} ${n === 1 ? "application" : "applications"}`;
  const shown = applications.slice(0, MAX_TAGS);
  const extra = n - shown.length;

  return (
    <div className="min-w-0" onClick={(e) => e.stopPropagation()} onMouseEnter={() => later(true, HOVER_OPEN_MS)} onMouseLeave={() => later(false, HOVER_CLOSE_MS)}>
      <Popover open={open} onOpenChange={(o) => { clear(); setOpen(o); }}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={`${label} for ${studentName}`}
            // A click always OPENS (hover may already have opened it; Radix's own toggle would close it again).
            // Radix skips its toggle when the click is default-prevented. Enter/Space fire this click too.
            onClick={(e) => { e.preventDefault(); clear(); setOpen(true); }}
            className="-ml-1 flex w-full min-w-0 items-center gap-1.5 rounded-ds-xs px-1 py-0.5 text-left hover:bg-ds-hover"
          >
            <Badge look="v2" variant="neutral" className="shrink-0 font-semibold tabular-nums">{n}</Badge>
            {shown.map((a) => (
              <Badge key={a.id} look="v2" variant="neutral" className="min-w-0 max-w-[110px] shrink">
                <TruncatedText text={a.university_name} />
              </Badge>
            ))}
            {extra > 0 && <span className="shrink-0 text-xs text-ds-muted">+{extra}</span>}
          </button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[340px] p-0" onClick={(e) => e.stopPropagation()} onOpenAutoFocus={(e) => e.preventDefault()}>
          <div onMouseEnter={() => clear()} onMouseLeave={() => later(false, HOVER_CLOSE_MS)}>
            <div className="border-b border-ds-divider px-3 py-2 text-sm font-medium text-ds-ink">
              {studentName} · {label}
            </div>
            <ul className="max-h-[320px] overflow-y-auto py-1">
              {applications.map((a) => (
                <li key={a.id}>
                  <Link href={`/applications/${a.id}`} prefetch={false} className="block px-3 py-2 hover:bg-ds-hover">
                    <span className="flex items-center justify-between gap-2">
                      <span className="min-w-0 truncate text-sm font-semibold text-ds-ink">{a.university_name}</span>
                      {a.stage && <StatusBadge slug="" name={a.stage.name} color={a.stage.color ?? undefined} terminalType={a.stage.terminal_type} />}
                    </span>
                    <span className="block truncate text-xs text-ds-muted">
                      {[a.program_name, intakeLabel(a)].filter(Boolean).join(" · ")}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  );
}
