"use client";

import { useState } from "react";
import Link from "next/link";
import { EnvelopeSimpleIcon, PhoneIcon, DotsThreeIcon } from "@/components/icons";
import { MemberAvatar } from "@/components/ui/member-avatar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import type { Lead, LeadList } from "@/types/database";
import { formatDate } from "@/lib/date";

interface ListFunnelBoardProps {
  lists: LeadList[];
  leadsByListId: Record<string, Lead[]>;
  memberNames: Record<string, string>;
  /** list_id -> exact lead count (lead_aggregates' `list` dimension) — replaces the
   * capped `leadsByListId[id].length` the column header used to show. */
  listCounts: Record<string, number>;
  /** list_id -> sorted distinct statuses present in that list, DB-driven instead of
   * derived from whatever page of leads happened to load. */
  listStatuses: Record<string, string[]>;
}

function LeadMiniCard({ lead, assigneeName }: { lead: Lead; assigneeName: string | null }) {
  const name = [lead.first_name, lead.last_name].filter(Boolean).join(" ") || "Unnamed Lead";
  return (
    <Link
      href={`/leads/${lead.id}`}
      prefetch={false}
      className="block rounded-[12px] bg-white pb-[9px] pt-[10px] transition-shadow hover:shadow-sm"
    >
      <p className="truncate px-3 text-[14px] font-medium leading-[1.4] text-[#101112]">{name}</p>
      {lead.email && (
        <div className="flex min-w-0 items-center gap-2 px-3 py-[3px] text-[13px] leading-[1.4] text-[#6b6f76]">
          <EnvelopeSimpleIcon className="h-[14px] w-[14px] shrink-0 text-[#9a9ea5]" />
          <span className="truncate">{lead.email}</span>
        </div>
      )}
      {lead.phone && (
        <div className="flex min-w-0 items-center gap-2 px-3 py-[3px] text-[13px] leading-[1.4] text-[#6b6f76]">
          <PhoneIcon className="h-[14px] w-[14px] shrink-0 text-[#9a9ea5]" />
          <span className="truncate">{lead.phone}</span>
        </div>
      )}
      <div className="mt-[6px] flex items-center justify-between gap-2 px-3 text-[12px] tabular-nums text-[#9a9ea5]">
        <span className="flex min-w-0 items-center gap-2 text-[13px] text-[#2b2d2f]">
          {lead.assigned_to && assigneeName ? <MemberAvatar userId={lead.assigned_to} name={assigneeName} size={18} /> : null}
          <span className={`truncate ${assigneeName ? "" : "text-[rgba(0,0,0,.42)]"}`}>{assigneeName ?? "Unassigned"}</span>
        </span>
        <span className="shrink-0">{formatDate(lead.created_at)}</span>
      </div>
    </Link>
  );
}

/** Read-only Kanban view keyed off lead-list membership, not pipeline stages.
 * No drag-and-drop by design — this is a view, not a move tool. */
export function ListFunnelBoard({ lists, leadsByListId, memberNames, listCounts, listStatuses }: ListFunnelBoardProps) {
  const [columnStatusFilters, setColumnStatusFilters] = useState<Record<string, string>>({});

  return (
    <div className="flex-1 flex gap-4 overflow-x-auto pb-2">
      {lists.map((list) => {
        const allLeads = leadsByListId[list.id] ?? [];
        const activeStatus = columnStatusFilters[list.id];
        const leads = activeStatus && activeStatus !== "all"
          ? allLeads.filter((l) => l.status === activeStatus)
          : allLeads;
        const availableStatuses = listStatuses[list.id] ?? [];
        return (
          <div key={list.id} className="flex h-full w-80 min-w-80 shrink-0 flex-col rounded-lg bg-sidebar-bg">
            <div className="flex shrink-0 items-center gap-2 px-3 py-3">
              <div
                className="h-3 w-3 rounded-full shrink-0"
                style={{ backgroundColor: list.color ?? "#94a3b8" }}
              />
              <h3 className="text-sm font-semibold truncate flex-1">{list.name}</h3>
              <span className="text-xs text-muted-foreground">
                {listCounts[list.id] ?? 0} {(listCounts[list.id] ?? 0) === 1 ? "lead" : "leads"}
              </span>
              {availableStatuses.length > 0 && (
                <Popover>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      className={`shrink-0 rounded p-1 transition-colors hover:bg-black/5 ${
                        activeStatus && activeStatus !== "all"
                          ? "text-primary"
                          : "text-muted-foreground"
                      }`}
                      title="Filter by status"
                      aria-label="Column menu: filter by status"
                    >
                      <DotsThreeIcon className="h-4 w-4" />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent align="end" className="w-44 p-1">
                    <button
                      type="button"
                      onClick={() => setColumnStatusFilters((prev) => ({ ...prev, [list.id]: "all" }))}
                      className={`w-full text-left text-xs px-2 py-1.5 rounded hover:bg-muted transition-colors flex items-center justify-between ${
                        !activeStatus || activeStatus === "all" ? "font-medium text-foreground" : "text-muted-foreground"
                      }`}
                    >
                      All statuses
                      {(!activeStatus || activeStatus === "all") && (
                        <span className="text-primary text-[10px]">✓</span>
                      )}
                    </button>
                    {availableStatuses.map((slug) => (
                      <button
                        key={slug}
                        type="button"
                        onClick={() => setColumnStatusFilters((prev) => ({ ...prev, [list.id]: slug }))}
                        className={`w-full text-left text-xs px-2 py-1.5 rounded hover:bg-muted transition-colors flex items-center justify-between capitalize ${
                          activeStatus === slug ? "font-medium text-foreground" : "text-muted-foreground"
                        }`}
                      >
                        {slug}
                        {activeStatus === slug && (
                          <span className="text-primary text-[10px]">✓</span>
                        )}
                      </button>
                    ))}
                  </PopoverContent>
                </Popover>
              )}
            </div>
            <div className="min-h-40 flex-1 space-y-2 overflow-y-auto rounded-lg px-2 pb-2">
              {leads.length === 0 ? (
                <div className="flex items-center justify-center h-full text-xs text-muted-foreground py-8">
                  No leads
                </div>
              ) : (
                leads.map((lead) => (
                  <LeadMiniCard
                    key={lead.id}
                    lead={lead}
                    assigneeName={lead.assigned_to ? memberNames[lead.assigned_to] ?? null : null}
                  />
                ))
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
