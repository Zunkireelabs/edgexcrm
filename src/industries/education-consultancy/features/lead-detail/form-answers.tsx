"use client";

import { useState, useSyncExternalStore } from "react";
import { cn } from "@/lib/utils";
import type { LeadAnswerRow } from "@/lib/email/notify/events/new-lead-answers";
import type { LeadSubmissionSnapshot } from "@/lib/leads/submission-history";
import { formatDateTime } from "@/lib/date";
import { answerGroups, type AnswerGroup } from "./lib/form-answers";

const never = () => () => {};

const FIRST = 5;
const LINK = "rounded-[4px] outline-none focus-visible:ring-2 focus-visible:ring-[#266df0]/50";

/** Key left, value right: the Details list's row look, but long values wrap. */
export function AnswerRows({ rows }: { rows: LeadAnswerRow[] }) {
  return (
    <dl className="m-0">
      {rows.map((r, i) => (
        <div key={i} className="flex min-h-8 items-start gap-2 px-1.5 py-1.5">
          <dt className="w-[106px] shrink-0 break-words text-[12px] font-medium leading-5 text-black/[.63]">{r.label}</dt>
          <dd className="m-0 min-w-0 flex-1 whitespace-pre-wrap break-words text-[13px] font-medium leading-5">{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Group({ group, newest }: { group: AnswerGroup; newest: boolean }) {
  const [open, setOpen] = useState(newest);
  const [all, setAll] = useState(false);
  const n = group.rows.length;
  // The time is in the viewer's zone, which the server doesn't know: add it once in the browser, or hydration mismatches.
  const inBrowser = useSyncExternalStore(never, () => true, () => false);
  const heading = inBrowser && group.at ? `${group.title} · ${formatDateTime(group.at)}` : group.title;
  return (
    <div>
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={cn(LINK, "flex w-full items-start gap-1.5 px-1.5 py-1 text-left text-[12px] font-medium leading-4 text-black/50 hover:text-[#101112]")}>
        <span aria-hidden>{open ? "▾" : "▸"}</span>
        <span className="min-w-0 flex-1 break-words">{heading}{!open && ` · ${n} answer${n === 1 ? "" : "s"}`}</span>
      </button>
      {open && (
        <>
          <AnswerRows rows={all ? group.rows : group.rows.slice(0, FIRST)} />
          {n > FIRST && (
            <button type="button" onClick={() => setAll(!all)} className={cn(LINK, "px-1.5 py-1 text-[13px] text-[#266df0] hover:underline")}>
              {all ? "Show fewer" : `Show all ${n} answers`}
            </button>
          )}
        </>
      )}
    </div>
  );
}

export function FormAnswers({ history, customFields, leadForm }: { history?: LeadSubmissionSnapshot[]; customFields?: Record<string, unknown> | null; leadForm?: LeadSubmissionSnapshot["form"] }) {
  const groups = answerGroups(history, customFields, leadForm);
  if (groups.length === 0) return null;
  return (
    <section aria-label="Form answers" className="mt-2.5">
      <div className="flex h-9 items-center px-4"><h2 className="m-0 text-[14px] font-medium leading-5 text-[#101112]">Form answers</h2></div>
      <div className="px-2.5">{groups.map((g, i) => <Group key={g.id} group={g} newest={i === 0} />)}</div>
    </section>
  );
}
