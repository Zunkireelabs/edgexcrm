"use client";

// EDGEX-234: "Other applications" under Details in the Application page's right column: a notice, then one card per
// other application of the same student (each opens that application). Read-only; data from useOtherApplications.

import { useState } from "react";
import Link from "next/link";
import { InfoIcon, StackIcon } from "@/components/icons";
import { cn } from "@/lib/utils";
import { RailSection } from "../../lead-detail/right-rail";
import { applicationDetailHref } from "../lib/applications-url";
import { OTHER_SHOWN, firstNameOf, isEnded, otherApplicationsNotice, type OtherApplication } from "../lib/other-applications";
import { useOtherApplications } from "../hooks/use-other-applications";

const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join("");

function StageTag({ stage }: { stage: NonNullable<OtherApplication["stage"]> }) {
  const lost = stage.terminal_type === "lost";
  const won = stage.terminal_type === "won";
  const color = stage.color && /^#[0-9a-f]{6}$/i.test(stage.color) ? stage.color : "#6b6f76";
  return (
    <span
      className="inline-flex min-w-0 items-center gap-1.5 rounded-[6px] px-1.5 py-0.5 text-[12px] font-medium leading-4"
      style={lost ? { backgroundColor: "#fdecea", color: "#b3261e" } : won ? { backgroundColor: "#e7f6ec", color: "#15803d" } : { backgroundColor: `${color}1a`, color: "#2b2d2f" }}
    >
      <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: lost ? "#b3261e" : won ? "#15803d" : color }} />
      <span className="truncate">{stage.name}</span>
    </span>
  );
}

function Card({ app, href, assignee }: { app: OtherApplication; href: string; assignee: string | null }) {
  const place = [app.intake_term, app.countries.join(", ")].filter(Boolean).join(" · ");
  return (
    <Link
      href={href} data-testid="other-application-card" data-ended={isEnded(app) ? "true" : "false"}
      className={cn(
        "block overflow-hidden rounded-[12px] shadow-[inset_0_0_0_1px_#eeeff1] outline-none transition hover:-translate-y-px hover:shadow-[inset_0_0_0_1px_#e0e2e5,0_2px_8px_rgba(16,17,18,.06)] focus-visible:ring-2 focus-visible:ring-[#266df0]/50",
        isEnded(app) && "opacity-60 hover:opacity-100 focus-visible:opacity-100",
      )}
    >
      <div className="px-3 pb-2.5 pt-2.5">
        <p className="m-0 line-clamp-2 text-[13.5px] font-semibold leading-[18px] text-[#101112]">{app.university_name}</p>
        <p className="m-0 mt-0.5 truncate text-[12.5px] leading-[18px] text-black/[.63]">{app.program_name}</p>
        {place && <p className="m-0 mt-0.5 truncate text-[12px] leading-4 text-black/50">{place}</p>}
      </div>
      <div className="flex items-center justify-between gap-2 border-t border-[#eeeff1] bg-[#fafafb] px-3 py-1.5">
        {app.stage ? <StageTag stage={app.stage} /> : <span />}
        {assignee && (
          <span className="flex min-w-0 items-center gap-1.5 text-[12px] text-black/[.63]">
            <span aria-hidden className="flex size-5 shrink-0 items-center justify-center rounded-full bg-[#e8eefc] text-[10px] font-semibold text-[#1d4ed8]">{initials(assignee)}</span>
            <span className="truncate">{assignee}</span>
          </span>
        )}
      </div>
    </Link>
  );
}

export function OtherApplicationsSection({
  leadId, currentId, studentName, teamMemberNames, boardQuery,
}: {
  leadId: string | null | undefined;
  currentId: string;
  studentName: string | null;
  teamMemberNames: Record<string, string>;
  /** The board's own query string, so a card's "← Applications" still returns to the same board view. */
  boardQuery: string;
}) {
  const state = useOtherApplications(leadId, currentId);
  const [all, setAll] = useState(false);
  const rows = state.rows ?? [];
  const notice = state.status === "ready" ? otherApplicationsNotice(rows, firstNameOf(studentName)) : null;
  const shown = all ? rows : rows.slice(0, OTHER_SHOWN);

  return (
    <section className="mt-2" data-testid="app-others" aria-label="Other applications">
      <div className="flex h-9 items-center gap-1.5 px-1 text-[14px] font-medium leading-5 text-black/[.63] [&_svg]:size-4">
        <StackIcon aria-hidden />Other applications
        {state.status === "ready" && rows.length > 0 && (
          <span className="rounded-full bg-[#f3f4f6] px-1.5 text-[12px] leading-[18px] text-[#6b6f76]" data-testid="other-applications-count">{rows.length}</span>
        )}
      </div>

      {state.status === "loading" && (
        <div className="space-y-2" data-testid="other-applications-loading" aria-busy="true">
          {/* About the height of the notice + 2 cards, so the column doesn't jump when the answer lands. */}
          <div className="h-[58px] animate-pulse rounded-[12px] bg-[#f3f4f6]" />
          {[0, 1].map((i) => <div key={i} className="h-[112px] animate-pulse rounded-[12px] bg-[#f3f4f6]" />)}
        </div>
      )}

      {state.status === "error" && (
        <p className="m-0 px-1 text-[13px] text-black/[.63]" data-testid="other-applications-error">Couldn&apos;t load other applications</p>
      )}

      {notice && (
        notice.none ? (
          <div className="flex items-start gap-2 rounded-[12px] bg-[#f6f7f9] p-2.5 px-3" data-testid="other-applications-none">
            <div>
              <p className="m-0 text-[13px] font-semibold leading-5 text-[#101112]">{notice.title}</p>
              <p className="m-0 text-[12px] leading-4 text-[#6b6f76]">{notice.line}</p>
            </div>
          </div>
        ) : (
          <>
            <div className="flex items-start gap-2.5 rounded-[12px] bg-[#eef4ff] p-2.5 px-3 shadow-[inset_0_0_0_1px_#d6e4fd]" data-testid="other-applications-notice">
              <span aria-hidden className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-[6px] bg-white text-[#266df0] [&_svg]:size-3.5"><InfoIcon /></span>
              <div className="min-w-0">
                <p className="m-0 text-[13px] font-semibold leading-5 text-[#101112]">{notice.title}</p>
                <p className="m-0 text-[12px] leading-4 text-[#2b2d2f]">{notice.line}</p>
              </div>
            </div>
            <div className="mt-2 space-y-2">
              {shown.map((a) => (
                <Card key={a.id} app={a} href={applicationDetailHref(a.id, boardQuery)} assignee={a.assigned_to ? teamMemberNames[a.assigned_to] ?? null : null} />
              ))}
            </div>
            {rows.length > OTHER_SHOWN && (
              <button
                type="button" onClick={() => setAll((v) => !v)} data-testid="other-applications-toggle"
                className="mt-2 flex h-7 w-full items-center justify-center rounded-[8px] text-[13px] font-medium text-black/[.63] outline-none hover:bg-[#f6f7f9] hover:text-[#101112] focus-visible:ring-2 focus-visible:ring-[#266df0]/50"
              >
                {all ? "Show less" : `Show ${rows.length - OTHER_SHOWN} more`}
              </button>
            )}
          </>
        )
      )}
    </section>
  );
}
