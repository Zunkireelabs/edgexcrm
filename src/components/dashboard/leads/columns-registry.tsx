"use client";

import { holderLabel } from "@/lib/leads/facet-labels";
import React from "react";
import Link from "next/link";
import type { Icon } from "@/components/icons";
import { EyeIcon, ArrowCounterClockwiseIcon } from "@/components/icons";
import { TruncatedText } from "@/components/ui/truncated-text";
import { prospectIndustryLabel } from "@/industries/it-agency/leads/prospect-industries";
import { suggestNextStep } from "@/industries/education-consultancy/features/next-step-suggestion/suggest";
import { MoveToListSelector } from "@/components/dashboard/leads/move-to-list-selector";
import { StageSelector } from "@/components/dashboard/leads/stage-selector";
import { QualifyRowButton } from "@/components/dashboard/leads/qualify-row-button";
import { AssigneeSelector, AssigneeChip } from "@/components/dashboard/leads/assignee-selector";
import type { Lead, LeadList, PipelineStage } from "@/types/database";
import { normalizeDestinations, normalizeFieldOfStudy } from "@/lib/leads/destination-normalize";
import { getLeadFullName } from "@/components/dashboard/lead/lead-name";
import { getLeadCity } from "@/lib/leads/lead-location";
import type { SortField } from "@/lib/leads/sort-fields";
import { sourceDisplayLabel, type SourceLabelMaps } from "@/lib/leads/source-options";
import { formatDate, formatDateTime } from "@/lib/date";
import { LeadApplicationsCell } from "@/industries/education-consultancy/features/application-tracking/components/lead-applications-cell";
import type { LeadApplicationSummary } from "@/industries/education-consultancy/features/application-tracking/lib/lead-application-summaries";

// Fixed cap for the mobile card-style sub-block (not part of desktop column resize).
export const EMAIL_MOBILE_WIDTH = 140;

export interface LeadColumnCtx {
  memberMap: Record<string, string>;
  memberNames?: Record<string, string>;
  formMap: Record<string, string>;
  /** EDGEX-204: option value -> label for the Source category / channel / page-account columns (education). */
  sourceLabels?: SourceLabelMaps;
  entityMap: Record<string, string>;
  branchMap: Record<string, string>;
  memberBranchMap: Record<string, string>;
  roleMap?: Record<string, string>;
  stages: PipelineStage[];
  industryId: string | null | undefined;
  selectedIds: Set<string>;
  unreadLeadIds: Set<string>;
  /** Team & Lead Performance's tenant-configurable stale threshold (days) — powers the
   *  "Follow-up needed" row badge below (education_consultancy only). */
  followUpStaleDays?: number;
  onToggleSelect: (id: string) => void;
  onPreviewToggle: (id: string) => void;
  onTagUpdate: (leadId: string, tags: string[]) => void;
  onTypeUpdate: (leadId: string, type: string) => void;
  leadLists?: LeadList[];
  onListMove?: (leadId: string, listId: string, archiveReason?: string) => Promise<void>;
  canEditLeads?: boolean;
  isAdmin?: boolean;
  onStageChange?: (leadId: string, stageId: string) => Promise<void>;
  viewMode?: "trash" | "archived" | "normal";
  onRestore?: (leadId: string) => Promise<void>;
  /** it_agency Sales Leads "no next task" flag — lead IDs with at least one open (todo/in_progress) task. */
  openTaskLeadIds?: Set<string>;
  /** Members eligible for inline reassignment via the Assigned column's picker. Non-education industries only. */
  assignableMembers?: { user_id: string; name: string; email: string }[];
  /** Inline lead reassignment from the Assigned column (non-education industries, normal view, admin/owner only). */
  onAssignChange?: (leadId: string, memberId: string | null) => Promise<void>;
  /** EDGEX-216 (education): each visible lead's applications. undefined = not loaded for this industry, null = loading. */
  applicationsByLead?: Map<string, LeadApplicationSummary[]> | null;
  /** EDGEX-216: the applications request failed (the cell shows "—", never "None"). */
  applicationsError?: boolean;
}

/** EDGEX-216: the Applications cell for one lead (shared by the legacy table td and the v2 grid). Trash shows "—". */
export function leadApplicationsCell(lead: Lead, ctx: LeadColumnCtx): React.ReactNode {
  if (ctx.viewMode === "trash") return <span className="text-ds-faint">—</span>;
  return (
    <LeadApplicationsCell
      applications={ctx.applicationsByLead === undefined ? undefined : ctx.applicationsByLead === null ? null : (ctx.applicationsByLead.get(lead.id) ?? [])}
      error={ctx.applicationsError}
      studentName={getLeadFullName(lead)}
    />
  );
}

/** Sort keys the table's sort state understands (leads-table.tsx SortField). */
export type V2SortField = SortField;

/** Leads table v2 (EDGEX-117) presentation for a column. Populated by table/v2-columns.tsx. */
export interface LeadColumnV2 {
  width: number;
  icon?: Icon;
  /** Header title when it differs from `label`, e.g. "Assigned to". */
  label?: string;
  /** Cell content (the grid supplies the td). Omitted: the legacy renderTd children are reused. */
  cell?: (lead: Lead, ctx: LeadColumnCtx) => React.ReactNode;
  /** Omitted when the list API cannot sort this column. */
  sort?: V2SortField;
  /** Key in the filter registry, for "Filter by …". */
  filterFieldKey?: string;
  /** Small pill after the header title, e.g. "Preview". */
  badge?: string;
  /** EDGEX-240: a per-column minimum width (px) for the rows on screen: dragging cannot go below it and a stored narrower width is lifted to it. */
  minWidth?: (leads: Lead[], ctx: LeadColumnCtx) => number;
}

export interface LeadColumn {
  key: string;
  label: string;
  group: "standard" | "industry" | "custom";
  industries?: string[];
  /** Hide the column for these industries (a same-key education variant replaces it). */
  notIndustries?: string[];
  required?: boolean;
  defaultVisible?: boolean;
  thClassName?: string;
  tdClassName?: string;
  renderTh: (ctx: LeadColumnCtx) => React.ReactNode;
  renderTd: (lead: Lead, ctx: LeadColumnCtx) => React.ReactNode;
  v2?: LeadColumnV2;
}

// ─── follow-up-needed / callback-due row badges (education_consultancy only, ───
// migration 250) — same rule as edu-team-relay.tsx's needsFollowUp()/followUpLabel(),
// now computed directly off the real last_touched_at/callback_due_at columns instead
// of derived client-side from raw activity rows. Fallback mirrors
// DEFAULT_FOLLOW_UP_STALE_DAYS in thresholds.ts — not imported directly to avoid
// pulling an industries/ import into this shared component for a value that's
// already threaded through ctx.followUpStaleDays with the real default applied
// upstream (leads-table.tsx).
export const FALLBACK_FOLLOW_UP_STALE_DAYS = 3;

// Exported for leads-table.tsx: the row-indicator bar (left-edge anchor column)
// and the callback-due-floats-to-top display partition both need these outside
// this file now that the dot they used to live next to has moved.
export function followUpBadgeLabel(lead: Lead, staleDays: number): string | null {
  // on_hold (migration 251) — "customer asked to wait" — suppresses this signal
  // entirely, regardless of how stale last_touched_at is. Mirrors
  // compileFollowUpNeeded's on_hold.eq.false clause (src/lib/filters/registry/leads.ts)
  // so the row badge and the "Follow-up needed" filter/sort never disagree.
  if (lead.on_hold) return null;
  if (!lead.last_touched_at) return "Never touched";
  const days = Math.floor((Date.now() - new Date(lead.last_touched_at).getTime()) / (1000 * 60 * 60 * 24));
  return days >= staleDays ? `${days}d since touch` : null;
}

// Callback-due is NEVER suppressed by on_hold — a missed-call callback stays
// time-sensitive regardless of hold status.
export function isCallbackDue(lead: Lead): boolean {
  return !!lead.callback_due_at && new Date(lead.callback_due_at).getTime() <= Date.now();
}

/** Plain-text suggestion for the "Next step · Orca" column (education only). Shared by the legacy td and the v2 cell. */
export function nextStepFor(lead: Lead, ctx: Pick<LeadColumnCtx, "leadLists" | "followUpStaleDays">) {
  const stageSlug = ctx.leadLists?.find((l) => l.id === lead.list_id)?.slug ?? null;
  return suggestNextStep({ lead, stageSlug, staleDays: ctx.followUpStaleDays ?? FALLBACK_FOLLOW_UP_STALE_DAYS });
}

// ─── inline sub-components (moved from leads-table.tsx) ───────────────────────

function LeadTypeToggle({ lead, onUpdate }: { lead: Lead; onUpdate: (type: string) => void }) {
  const currentType = lead.lead_type || "lead";
  const nextType = currentType === "lead" ? "prospect" : "lead";

  async function toggle() {
    onUpdate(nextType);
    try {
      const res = await fetch(`/api/v1/leads/${lead.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ lead_type: nextType }),
      });
      if (!res.ok) throw new Error();
    } catch {
      onUpdate(currentType);
    }
  }

  return (
    <button
      onClick={toggle}
      className={`inline-flex items-center px-1.5 py-0.5 rounded-[4px] border-[0.5px] text-[10px] font-semibold cursor-pointer transition-colors ${
        currentType === "prospect"
          ? "bg-purple-100 text-purple-700 border-purple-300 hover:bg-purple-200"
          : "bg-gray-100 text-gray-600 border-gray-300 hover:bg-gray-200"
      }`}
      title={`Click to change to ${nextType}`}
    >
      {currentType === "prospect" ? "Prospect" : "Lead"}
    </button>
  );
}

const TAG_CLASSES_BY_VALUE: Record<string, string> = {
  other: "bg-amber-100 text-amber-700 border-amber-300 hover:bg-amber-200",
  student: "bg-blue-100 text-blue-700 border-blue-300 hover:bg-blue-200",
};
const TAG_LABELS_BY_VALUE: Record<string, string> = { other: "Other", student: "Student" };

function LeadTagToggle({ lead, onUpdate }: { lead: Lead; onUpdate: (tags: string[]) => void }) {
  const currentTag = lead.tags?.includes("other") ? "other" : "student";
  const nextTag = currentTag === "student" ? "other" : "student";

  async function toggle() {
    const newTags = [nextTag];
    onUpdate(newTags);
    try {
      const res = await fetch(`/api/v1/leads/${lead.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tags: newTags }),
      });
      if (!res.ok) throw new Error();
    } catch {
      onUpdate(lead.tags || ["student"]);
    }
  }

  return (
    <button
      onClick={toggle}
      className={`inline-flex items-center px-1.5 py-0.5 rounded-[4px] border-[0.5px] text-[10px] font-semibold cursor-pointer transition-colors ${TAG_CLASSES_BY_VALUE[currentTag]}`}
      title={`Click to change to ${nextTag}`}
    >
      {TAG_LABELS_BY_VALUE[currentTag]}
    </button>
  );
}

// ─── Static column catalog ─────────────────────────────────────────────────────

const STATIC_COLUMNS: LeadColumn[] = [
  // ── ANCHOR: select (non-removable, always first — rendered via dedicated anchor slot)
  // Handled outside the column map in leads-table; included here only so Phase 2 can
  // reference it. Not returned by getLeadColumns().

  // ── name (required anchor, always first after select)
  {
    key: "name",
    label: "Name",
    group: "standard",
    required: true,
    defaultVisible: true,
    renderTh: () => (
      <th key="name" className="px-3 py-2 text-left text-xs font-medium text-gray-600 w-[200px]">
        Name
      </th>
    ),
    renderTd: (lead, ctx) => {
      return (
        <td key="name" className="px-3 py-1.5">
          {/* @container: the inline preview icon only renders once this cell has room for it —
              driven by the cell's real (possibly drag-resized) width, not a guessed breakpoint. */}
          <div className="group/name relative @container/name flex items-center gap-1 min-w-0 w-full">
            {ctx.unreadLeadIds.has(lead.id) && (
              <span
                className="absolute -left-2.5 top-1/2 -translate-y-1/2 w-1.5 h-1.5 rounded-full bg-red-500"
                aria-label="Unread notification"
              />
            )}
            <Link
              href={`/leads/${lead.id}`}
              prefetch={false}
              className="flex-1 block min-w-0 text-sm font-medium text-[#0f0f10] hover:underline"
            >
              <TruncatedText
                text={getLeadFullName(lead, "—")}
              />
            </Link>
            <button
              onClick={(e) => {
                e.stopPropagation();
                ctx.onPreviewToggle(lead.id);
              }}
              aria-label="Preview lead"
              title="Preview"
              className="hidden md:@[110px]/name:inline-flex shrink-0 items-center justify-center h-6 w-6 rounded text-gray-500 opacity-0 group-hover/name:opacity-100 hover:bg-gray-100 hover:text-gray-700 transition-opacity"
            >
              <EyeIcon size={14} />
            </button>
          </div>
          {/* Mobile: email + preview icon */}
          <div className="flex items-center gap-2 md:hidden">
            <div className="text-xs text-gray-500">
              <TruncatedText text={lead.email || ""} maxWidth={EMAIL_MOBILE_WIDTH} />
            </div>
            <button
              onClick={(e) => {
                e.stopPropagation();
                ctx.onPreviewToggle(lead.id);
              }}
              className="shrink-0 p-1 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded"
            >
              <EyeIcon size={14} />
            </button>
          </div>
        </td>
      );
    },
  },

  // ── tags (education_consultancy only, defaultVisible when showTags)
  {
    key: "tags",
    label: "Tag",
    group: "standard",
    industries: ["education_consultancy"],
    defaultVisible: true,
    renderTh: () => (
      <th key="tags" className="px-3 py-2 text-left text-xs font-medium text-gray-600 hidden md:table-cell w-[70px]">
        Tag
      </th>
    ),
    renderTd: (lead, ctx) => (
      <td key="tags" className="px-3 py-1.5 hidden md:table-cell" onClick={(e) => e.stopPropagation()}>
        <LeadTagToggle
          lead={lead}
          onUpdate={(newTags) => ctx.onTagUpdate(lead.id, newTags)}
        />
      </td>
    ),
  },

  // ── type / list (education_consultancy + travel_agency)
  {
    key: "lead_type",
    label: "Stage",
    group: "standard",
    industries: ["education_consultancy", "travel_agency"],
    defaultVisible: true,
    renderTh: () => (
      <th key="lead_type" className="px-3 py-2 text-left text-xs font-medium text-gray-600 hidden md:table-cell w-[160px]">
        Stage
      </th>
    ),
    renderTd: (lead, ctx) => {
      // Recycle-bin views (Delete / Archived) replace the move control with Restore.
      if (ctx.viewMode === "trash" || ctx.viewMode === "archived") {
        return (
          <td key="lead_type" className="px-3 py-1.5 hidden md:table-cell" onClick={(e) => e.stopPropagation()}>
            {ctx.onRestore ? (
              <button
                type="button"
                onClick={() => ctx.onRestore!(lead.id)}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] border border-emerald-300 text-[10px] font-semibold bg-emerald-50 text-emerald-700 hover:bg-emerald-100 transition-colors"
              >
                <ArrowCounterClockwiseIcon className="w-3 h-3" />
                Restore
              </button>
            ) : (
              <span className="text-xs text-muted-foreground">
                {ctx.viewMode === "trash" ? "Deleted" : "Archived"}
              </span>
            )}
          </td>
        );
      }
      const intakeList = ctx.leadLists?.find((l) => l.is_intake);
      const qualifiedList = ctx.leadLists?.find((l) => l.slug === "qualified");
      const isInIntake = intakeList && lead.list_id === intakeList.id;
      return (
        <td key="lead_type" className="px-3 py-1.5 hidden md:table-cell" onClick={(e) => e.stopPropagation()}>
          {ctx.leadLists && ctx.leadLists.length > 0 && ctx.onListMove ? (
            <div className="flex flex-col gap-0.5 items-start">
              <MoveToListSelector
                leadId={lead.id}
                currentListId={lead.list_id ?? null}
                lists={ctx.isAdmin ? ctx.leadLists : ctx.leadLists.filter((l) => !l.is_staging && !l.is_archive)}
                onMove={(listId, archiveReason) => ctx.onListMove!(lead.id, listId, archiveReason)}
              />
              {ctx.industryId === "education_consultancy" && isInIntake && qualifiedList && (
                <QualifyRowButton
                  leadId={lead.id}
                  currentDestinations={(lead as { destinations?: string[] }).destinations ?? []}
                  currentFieldOfStudy={(lead as { field_of_study?: string | null }).field_of_study ?? null}
                  currentDegreeLevel={(lead as { degree_level?: string | null }).degree_level ?? null}
                  qualifiedList={qualifiedList}
                  onQualified={(listId) => ctx.onListMove!(lead.id, listId)}
                />
              )}
            </div>
          ) : (
            <LeadTypeToggle
              lead={lead}
              onUpdate={(newType) => ctx.onTypeUpdate(lead.id, newType)}
            />
          )}
        </td>
      );
    },
  },

  // ── applications (EDGEX-216, education_consultancy only): count + universities + pop-up, right after Stage
  {
    key: "applications",
    label: "Applications",
    group: "standard",
    industries: ["education_consultancy"],
    defaultVisible: true,
    renderTh: () => (
      <th key="applications" className="px-3 py-2 text-left text-xs font-medium text-gray-600 hidden md:table-cell min-w-[200px]">
        Applications
      </th>
    ),
    renderTd: (lead, ctx) => (
      <td key="applications" className="px-3 py-1.5 hidden md:table-cell">
        {leadApplicationsCell(lead, ctx)}
      </td>
    ),
  },

  // ── email
  {
    key: "email",
    label: "Email",
    group: "standard",
    defaultVisible: true,
    renderTh: () => (
      <th key="email" className="px-3 py-2 text-left text-xs font-medium text-gray-600 hidden md:table-cell w-[220px]">
        Email
      </th>
    ),
    renderTd: (lead) => (
      <td key="email" className="px-3 py-1.5 hidden md:table-cell text-sm font-normal text-[#787871]">
        <TruncatedText text={lead.email || ""} className="min-w-[140px]" />
      </td>
    ),
  },

  // ── phone
  {
    key: "phone",
    label: "Phone",
    group: "standard",
    defaultVisible: false,
    renderTh: () => (
      <th key="phone" className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[120px]">
        Phone
      </th>
    ),
    renderTd: (lead) => (
      <td key="phone" className="px-3 py-1.5 text-sm font-normal text-[#787871]">
        {lead.phone || <span className="text-gray-400">—</span>}
      </td>
    ),
  },

  // ── location (city + country)
  {
    key: "location",
    label: "Location",
    group: "standard",
    defaultVisible: true,
    renderTh: () => (
      <th key="location" className="px-3 py-2 text-left text-xs font-medium text-gray-600 hidden lg:table-cell min-w-[100px]">
        Location
      </th>
    ),
    renderTd: (lead) => {
      const city = getLeadCity(lead);
      // Country-only leads (e.g. a contact form that only asks for country, never
      // city) previously showed "—" here even though lead.country was captured
      // correctly — this column ignored country entirely. Fall back to it, and
      // combine when both are present, so the column matches what "Location" implies.
      const location = city && lead.country ? `${city}, ${lead.country}` : city || lead.country;
      return (
        <td key="location" className="px-3 py-1.5 hidden lg:table-cell text-sm font-normal text-[#787871]">
          {location || <span className="text-gray-400">—</span>}
        </td>
      );
    },
  },

  // ── assigned
  {
    key: "assigned",
    label: "Assigned",
    group: "standard",
    defaultVisible: true,
    renderTh: () => (
      <th key="assigned" className="px-3 py-2 text-left text-xs font-medium text-gray-600 hidden lg:table-cell min-w-[120px]">
        Assigned
      </th>
    ),
    renderTd: (lead, ctx) => {
      const label = holderLabel(lead.assigned_to, ctx.memberNames, ctx.memberMap);

      // Education: same read-only AssigneeChip visual as other industries, but never
      // routed through AssigneeSelector — protects counselor / shared-pool /
      // branch-manager assignment logic that reads/writes assigned_to elsewhere.
      if (ctx.industryId === "education_consultancy") {
        return (
          <td key="assigned" className="px-3 py-1.5 hidden lg:table-cell text-sm font-normal text-[#787871]">
            <AssigneeChip seed={lead.assigned_to ?? null} label={label} />
          </td>
        );
      }

      const editable =
        !!ctx.isAdmin &&
        !!ctx.onAssignChange &&
        !!ctx.assignableMembers &&
        ctx.assignableMembers.length > 0;

      return (
        <td key="assigned" className="px-3 py-1.5 hidden lg:table-cell" onClick={(e) => e.stopPropagation()}>
          {editable ? (
            <AssigneeSelector
              currentAssigneeId={lead.assigned_to ?? null}
              members={ctx.assignableMembers!}
              onChange={(memberId) => ctx.onAssignChange!(lead.id, memberId)}
            />
          ) : (
            <AssigneeChip seed={lead.assigned_to ?? null} label={label} />
          )}
        </td>
      );
    },
  },

  // ── status
  {
    key: "status",
    label: "Status",
    group: "standard",
    defaultVisible: true,
    renderTh: () => (
      <th key="status" className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[100px]">
        Status
      </th>
    ),
    renderTd: (lead, ctx) => {
      // Stages of THIS lead's pipeline (ctx.stages spans all pipelines).
      const leadStages = ctx.stages.filter((s) => s.pipeline_id === lead.pipeline_id);
      const stage =
        leadStages.find((s) => s.id === lead.stage_id) ??
        ctx.stages.find((s) => s.id === lead.stage_id);
      // Editable inline when the user can edit leads and the lead's pipeline stages
      // are available. Trash/archive views pass no onStageChange ⇒ read-only badge.
      const editable = !!ctx.canEditLeads && !!ctx.onStageChange && leadStages.length > 0;
      const badgeColors: Record<string, string> = {
        new: "bg-blue-100 text-blue-800 border-blue-300",
        contacted: "bg-yellow-100 text-yellow-800 border-yellow-300",
        enrolled: "bg-green-100 text-green-800 border-green-300",
        rejected: "bg-red-100 text-red-800 border-red-300",
      };
      return (
        <td key="status" className="px-3 py-1.5" onClick={(e) => e.stopPropagation()}>
          {editable ? (
            <StageSelector
              currentStageId={lead.stage_id}
              stages={leadStages}
              onChange={(stageId) => ctx.onStageChange!(lead.id, stageId)}
            />
          ) : (
            <span
              className={`inline-flex items-center px-2 py-0.5 rounded-[4px] border-[0.5px] text-xs font-medium whitespace-nowrap ${
                stage ? "" : badgeColors[lead.status] || "bg-gray-100 text-gray-800 border-gray-300"
              }`}
              style={stage ? { backgroundColor: `${stage.color}20`, color: stage.color, borderColor: `${stage.color}66` } : undefined}
            >
              {stage?.name || lead.status}
            </span>
          )}
        </td>
      );
    },
  },

  // ── source (intake_source)
  {
    key: "source",
    label: "Source",
    group: "standard",
    defaultVisible: true,
    notIndustries: ["education_consultancy"],
    renderTh: () => (
      <th key="source" className="px-3 py-2 text-left text-xs font-medium text-gray-600 hidden md:table-cell min-w-[120px]">
        Source
      </th>
    ),
    renderTd: (lead, ctx) => {
      const formName = lead.form_config_id ? ctx.formMap[lead.form_config_id] : null;
      const source = formName || lead.intake_source;
      const label = formName || (source ? source.replace(/_/g, " ").replace(/\b\w/g, c => c.toUpperCase()) : null);
      return (
        <td key="source" className="px-3 py-1.5 hidden md:table-cell whitespace-nowrap">
          {label ? (
            <span className="text-xs px-2 py-0.5 rounded-[8px] bg-gray-100 text-gray-700 whitespace-nowrap">
              {label}
            </span>
          ) : (
            <span className="text-gray-400">—</span>
          )}
        </td>
      );
    },
  },

  // ── ref_code (affiliate code — education_consultancy only)
  {
    key: "ref_code",
    label: "Ref Code",
    group: "standard",
    defaultVisible: true,
    industries: ["education_consultancy"],
    renderTh: () => (
      <th key="ref_code" className="px-3 py-2 text-left text-xs font-medium text-gray-600 hidden md:table-cell min-w-[100px]">
        Ref Code
      </th>
    ),
    renderTd: (lead) => (
      <td key="ref_code" className="px-3 py-1.5 hidden md:table-cell whitespace-nowrap">
        {lead.ref_code ? (
          <span className="text-xs px-2 py-0.5 rounded-[4px] border border-amber-300 bg-amber-100 text-amber-800 font-medium whitespace-nowrap">
            {lead.ref_code}
          </span>
        ) : (
          <span className="text-gray-400">—</span>
        )}
      </td>
    ),
  },

  // ── destinations (preferred study destination(s) — education_consultancy only)
  {
    key: "destinations",
    label: "Destination",
    group: "standard",
    defaultVisible: true,
    industries: ["education_consultancy"],
    renderTh: () => (
      <th key="destinations" className="px-3 py-2 text-left text-xs font-medium text-gray-600 hidden md:table-cell min-w-[140px]">
        Destination
      </th>
    ),
    renderTd: (lead) => {
      const clean = lead.destinations ? normalizeDestinations(lead.destinations) : [];
      return (
        <td key="destinations" className="px-3 py-1.5 hidden md:table-cell">
          {clean.length > 0 ? (
            <span className="text-sm text-[#787871]">{clean.join(", ")}</span>
          ) : (
            <span className="text-gray-400">—</span>
          )}
        </td>
      );
    },
  },

  // ── EDGEX-204: the four profile Source fields as list columns (education_consultancy only) ───────────────────────
  // Same names and values as Edit profile -> Source: Source category / Source channel / Source page / account / Campaign.
  // Category and channel show the option LABEL (the stored value is a slug). Page / account falls back to the lead's
  // form_source for DISPLAY only (the old "Form Source" column). The old keys keep working in saved column layouts:
  // medium -> source_channel, form_source -> source_account (src/lib/leads/column-key-aliases.ts).
  {
    key: "source",
    label: "Source category",
    group: "standard",
    defaultVisible: true,
    industries: ["education_consultancy"],
    renderTh: () => (
      <th key="source" className="px-3 py-2 text-left text-xs font-medium text-gray-600 hidden md:table-cell min-w-[120px]">
        Source category
      </th>
    ),
    renderTd: (lead, ctx) => {
      const label = sourceDisplayLabel("category", lead.intake_source, ctx.sourceLabels);
      return (
        <td key="source" className="px-3 py-1.5 hidden md:table-cell whitespace-nowrap">
          {label ? (
            <span className="text-xs px-2 py-0.5 rounded-[8px] bg-gray-100 text-gray-700 whitespace-nowrap">{label}</span>
          ) : (
            <span className="text-gray-400">—</span>
          )}
        </td>
      );
    },
  },
  {
    key: "source_channel",
    label: "Source channel",
    group: "standard",
    defaultVisible: false,
    industries: ["education_consultancy"],
    renderTh: () => (
      <th key="source_channel" className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[120px]">
        Source channel
      </th>
    ),
    renderTd: (lead, ctx) => {
      const label = sourceDisplayLabel("channel", lead.intake_medium, ctx.sourceLabels);
      return (
        <td key="source_channel" className="px-3 py-1.5 text-sm font-normal text-[#787871] whitespace-nowrap">
          {label || <span className="text-gray-400">—</span>}
        </td>
      );
    },
  },
  {
    key: "source_account",
    label: "Source page / account",
    group: "standard",
    defaultVisible: true,
    industries: ["education_consultancy"],
    renderTh: () => (
      <th key="source_account" className="px-3 py-2 text-left text-xs font-medium text-gray-600 hidden md:table-cell min-w-[140px]">
        Source page / account
      </th>
    ),
    renderTd: (lead, ctx) => {
      // intake_account first (what the profile edits); the lead's form_source only fills in when it is empty.
      const display = sourceDisplayLabel("account", lead.intake_account, ctx.sourceLabels) || lead.form_source;
      return (
        <td key="source_account" className="px-3 py-1.5 hidden md:table-cell whitespace-nowrap">
          {display ? (
            <span className="text-xs px-2 py-0.5 rounded-[4px] border border-gray-300 bg-gray-100 text-gray-700 whitespace-nowrap">
              {display}
            </span>
          ) : (
            <span className="text-gray-400">—</span>
          )}
        </td>
      );
    },
  },
  {
    key: "campaign",
    label: "Campaign",
    group: "standard",
    defaultVisible: false,
    industries: ["education_consultancy"],
    renderTh: () => (
      <th key="campaign" className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[110px]">
        Campaign
      </th>
    ),
    renderTd: (lead) => (
      <td key="campaign" className="px-3 py-1.5 text-sm font-normal text-[#787871]">
        {lead.intake_campaign || <span className="text-gray-400">—</span>}
      </td>
    ),
  },
  // The form the lead came in through (what the old "Source" column used to show first). Optional, hidden by default.
  {
    key: "form",
    label: "Form",
    group: "standard",
    defaultVisible: false,
    industries: ["education_consultancy"],
    renderTh: () => (
      <th key="form" className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[120px]">
        Form
      </th>
    ),
    renderTd: (lead, ctx) => {
      const formName = lead.form_config_id ? ctx.formMap[lead.form_config_id] : null;
      return (
        <td key="form" className="px-3 py-1.5 text-sm font-normal text-[#787871] whitespace-nowrap">
          {formName || <span className="text-gray-400">—</span>}
        </td>
      );
    },
  },

  // ── medium (intake_medium)
  {
    key: "medium",
    label: "Medium",
    group: "standard",
    defaultVisible: false,
    notIndustries: ["education_consultancy"],
    renderTh: () => (
      <th key="medium" className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[100px]">
        Medium
      </th>
    ),
    renderTd: (lead) => (
      <td key="medium" className="px-3 py-1.5 text-sm font-normal text-[#787871]">
        {lead.intake_medium || <span className="text-gray-400">—</span>}
      </td>
    ),
  },

  // ── campaign (intake_campaign)
  {
    key: "campaign",
    label: "Campaign",
    group: "standard",
    defaultVisible: false,
    notIndustries: ["education_consultancy"],
    renderTh: () => (
      <th key="campaign" className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[110px]">
        Campaign
      </th>
    ),
    renderTd: (lead) => (
      <td key="campaign" className="px-3 py-1.5 text-sm font-normal text-[#787871]">
        {lead.intake_campaign || <span className="text-gray-400">—</span>}
      </td>
    ),
  },

  // ── last_activity
  {
    key: "last_activity",
    label: "Last activity",
    group: "standard",
    defaultVisible: true,
    renderTh: () => (
      <th key="last_activity" className="px-3 py-2 text-left text-xs font-medium text-gray-600 hidden md:table-cell min-w-[90px]">
        Last activity
      </th>
    ),
    renderTd: (lead) => (
      <td key="last_activity" className="px-3 py-1.5 hidden md:table-cell text-sm font-normal text-[#787871]">
        {formatDate(lead.last_activity_at)}
      </td>
    ),
  },

  // ── created (created_at)
  {
    key: "created",
    label: "Created",
    group: "standard",
    defaultVisible: false,
    renderTh: () => (
      <th key="created" className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[90px]">
        Created
      </th>
    ),
    renderTd: (lead) => (
      <td key="created" className="px-3 py-1.5 text-sm font-normal text-[#787871]">
        {formatDate(lead.created_at)}
      </td>
    ),
  },

  // ── updated_at — date + time (not date-only like Created/Last activity): an
  // active lead's updated_at can change several times a day, so date-only would
  // mostly just read "today" and add nothing beyond the existing Last activity
  // column. Requested by Manish (Admizz) — Edit Columns had no way to show it
  // even though the API/sort already support updated_at.
  {
    key: "updated_at",
    label: "Updated At",
    group: "standard",
    defaultVisible: false,
    renderTh: () => (
      <th key="updated_at" className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[140px]">
        Updated At
      </th>
    ),
    renderTd: (lead) => (
      <td key="updated_at" className="px-3 py-1.5 text-sm font-normal text-[#787871] whitespace-nowrap">
        {formatDateTime(lead.updated_at)}
      </td>
    ),
  },

  // ── preferred_contact
  {
    key: "preferred_contact",
    label: "Pref. Contact",
    group: "standard",
    defaultVisible: false,
    renderTh: () => (
      <th key="preferred_contact" className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[110px]">
        Pref. Contact
      </th>
    ),
    renderTd: (lead) => (
      <td key="preferred_contact" className="px-3 py-1.5 text-sm font-normal text-[#787871]">
        {lead.preferred_contact_method || <span className="text-gray-400">—</span>}
      </td>
    ),
  },

  // ── display_id
  {
    key: "display_id",
    label: "ID",
    group: "standard",
    defaultVisible: false,
    renderTh: () => (
      <th key="display_id" className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[80px]">
        ID
      </th>
    ),
    renderTd: (lead) => (
      <td key="display_id" className="px-3 py-1.5 text-sm font-normal text-[#787871]">
        {lead.display_id ? (
          <span className="text-xs px-2 py-0.5 rounded-[8px] bg-gray-100 text-gray-700 whitespace-nowrap">
            {lead.display_id}
          </span>
        ) : (
          <span className="text-gray-400">—</span>
        )}
      </td>
    ),
  },

  // ── ai_score
  {
    key: "ai_score",
    label: "AI Score",
    group: "standard",
    defaultVisible: false,
    renderTh: () => (
      <th key="ai_score" className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[80px]">
        AI Score
      </th>
    ),
    renderTd: (lead) => (
      <td key="ai_score" className="px-3 py-1.5 text-sm font-normal text-[#787871]">
        {lead.ai_score != null ? lead.ai_score : <span className="text-gray-400">—</span>}
      </td>
    ),
  },

  // ── ai_priority
  {
    key: "ai_priority",
    label: "AI Priority",
    group: "standard",
    defaultVisible: false,
    renderTh: () => (
      <th key="ai_priority" className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[90px]">
        AI Priority
      </th>
    ),
    renderTd: (lead) => (
      <td key="ai_priority" className="px-3 py-1.5 text-sm font-normal text-[#787871]">
        {lead.ai_priority || <span className="text-gray-400">—</span>}
      </td>
    ),
  },

  // ── next_step_orca (education_consultancy only; PREVIEW — rule-based, nothing stored)
  {
    key: "next_step_orca",
    label: "Next step · Orca",
    group: "industry",
    industries: ["education_consultancy"],
    defaultVisible: false,
    renderTh: () => (
      <th key="next_step_orca" className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[200px]">
        Next step · Orca
      </th>
    ),
    renderTd: (lead, ctx) => (
      <td key="next_step_orca" className="px-3 py-1.5 text-sm font-normal text-[#787871]">
        {nextStepFor(lead, ctx)?.text ?? <span className="text-gray-400">—</span>}
      </td>
    ),
  },

  // ── branch (Enterprise plan only — filtered by maxBranches in getLeadColumns)
  {
    key: "branch",
    label: "Branch",
    group: "standard",
    defaultVisible: true,
    renderTh: () => (
      <th key="branch" className="px-3 py-2 text-left text-xs font-medium text-gray-600 hidden md:table-cell min-w-[100px]">
        Branch
      </th>
    ),
    renderTd: (lead, ctx) => (
      <td key="branch" className="px-3 py-1.5 hidden md:table-cell text-sm font-normal text-[#787871]">
        {(() => {
          const bid = lead.branch_id ?? ctx.memberBranchMap[lead.assigned_to ?? ""] ?? null;
          return bid ? (ctx.branchMap[bid] ?? "—") : <span className="text-gray-400">—</span>;
        })()}
      </td>
    ),
  },

  // ─── IT Agency columns (industry-gated) ─────────────────────────────────────

  // ── company
  {
    key: "company",
    label: "Company",
    group: "industry",
    industries: ["it_agency"],
    defaultVisible: false,
    renderTh: () => (
      <th key="company" className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[140px]">
        Company
      </th>
    ),
    renderTd: (lead) => (
      <td key="company" className="px-3 py-1.5 text-sm font-normal text-[#787871]">
        {lead.company_name || <span className="text-gray-400">—</span>}
      </td>
    ),
  },

  // ── designation
  {
    key: "designation",
    label: "Designation",
    group: "industry",
    industries: ["it_agency"],
    defaultVisible: false,
    renderTh: () => (
      <th key="designation" className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[120px]">
        Designation
      </th>
    ),
    renderTd: (lead) => (
      <td key="designation" className="px-3 py-1.5 text-sm font-normal text-[#787871]">
        {lead.designation || <span className="text-gray-400">—</span>}
      </td>
    ),
  },

  // ── prospect_industry
  {
    key: "prospect_industry",
    label: "Prospect Industry",
    group: "industry",
    industries: ["it_agency"],
    defaultVisible: false,
    renderTh: () => (
      <th key="prospect_industry" className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[140px]">
        Prospect Industry
      </th>
    ),
    renderTd: (lead) => (
      <td key="prospect_industry" className="px-3 py-1.5 text-sm font-normal text-[#787871]">
        {prospectIndustryLabel(lead.prospect_industry) || <span className="text-gray-400">—</span>}
      </td>
    ),
  },

  // ── salutation
  {
    key: "salutation",
    label: "Salutation",
    group: "industry",
    industries: ["it_agency"],
    defaultVisible: false,
    renderTh: () => (
      <th key="salutation" className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[90px]">
        Salutation
      </th>
    ),
    renderTd: (lead) => (
      <td key="salutation" className="px-3 py-1.5 text-sm font-normal text-[#787871]">
        {lead.salutation || <span className="text-gray-400">—</span>}
      </td>
    ),
  },

  // ── company_email
  {
    key: "company_email",
    label: "Company Email",
    group: "industry",
    industries: ["it_agency"],
    defaultVisible: false,
    renderTh: () => (
      <th key="company_email" className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[160px]">
        Company Email
      </th>
    ),
    renderTd: (lead) => (
      <td key="company_email" className="px-3 py-1.5 text-sm font-normal text-[#787871]">
        {lead.company_email || <span className="text-gray-400">—</span>}
      </td>
    ),
  },

  // ── owner (owner_id → member)
  {
    key: "owner",
    label: "Owner",
    group: "industry",
    industries: ["it_agency"],
    defaultVisible: false,
    renderTh: () => (
      <th key="owner" className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[120px]">
        Owner
      </th>
    ),
    renderTd: (lead, ctx) => {
      const ownerEmail = lead.owner_id ? ctx.memberMap[lead.owner_id] : null;
      const ownerName = lead.owner_id ? ctx.memberNames?.[lead.owner_id] : null;
      return (
        <td key="owner" className="px-3 py-1.5 text-sm font-normal text-[#787871]">
          {ownerEmail ? (
            <span>{ownerName || ownerEmail.split("@")[0]}</span>
          ) : (
            <span className="text-gray-400">—</span>
          )}
        </td>
      );
    },
  },

  // ── data_completeness (Lead Processing funnel signal — structure only, no automation)
  {
    key: "data_completeness",
    label: "Data Completeness",
    group: "industry",
    industries: ["it_agency"],
    defaultVisible: true,
    renderTh: () => (
      <th key="data_completeness" className="px-3 py-2 text-left text-xs font-medium text-gray-600 hidden md:table-cell min-w-[120px]">
        Completeness
      </th>
    ),
    renderTd: (lead) => {
      const fields = [lead.company_name, lead.prospect_industry, lead.designation, lead.company_email];
      const filled = fields.filter((f) => !!f && String(f).trim() !== "").length;
      const total = fields.length;
      const pct = Math.round((filled / total) * 100);
      return (
        <td key="data_completeness" className="px-3 py-1.5 hidden md:table-cell">
          <div className="flex items-center gap-1.5">
            <div className="w-12 h-1.5 rounded-full bg-gray-200 overflow-hidden shrink-0">
              <div
                className={`h-full rounded-full ${pct === 100 ? "bg-emerald-500" : pct >= 50 ? "bg-amber-500" : "bg-gray-400"}`}
                style={{ width: `${pct}%` }}
              />
            </div>
            <span className="text-xs text-muted-foreground tabular-nums">{filled}/{total}</span>
          </div>
        </td>
      );
    },
  },

  // ── next_task (Sales Leads "no next task" signal — structure only, no automated alerting)
  {
    key: "next_task",
    label: "Next Task",
    group: "industry",
    industries: ["it_agency"],
    defaultVisible: true,
    renderTh: () => (
      <th key="next_task" className="px-3 py-2 text-left text-xs font-medium text-gray-600 hidden md:table-cell min-w-[100px]">
        Next Task
      </th>
    ),
    renderTd: (lead, ctx) => {
      if (!ctx.openTaskLeadIds) {
        return <td key="next_task" className="px-3 py-1.5 hidden md:table-cell" />;
      }
      const hasOpenTask = ctx.openTaskLeadIds.has(lead.id);
      return (
        <td key="next_task" className="px-3 py-1.5 hidden md:table-cell">
          {hasOpenTask ? (
            <span className="inline-flex items-center gap-1.5 text-xs text-emerald-700">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 shrink-0" />
              On track
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 text-xs text-red-600 font-medium">
              <span className="w-1.5 h-1.5 rounded-full bg-red-500 shrink-0" />
              No next task
            </span>
          )}
        </td>
      );
    },
  },

  // ── assigned_role (universal; default-visible only in staging cockpit via extraDefaultVisibleKeys)
  {
    key: "assigned_role",
    label: "Assigned (Role)",
    group: "standard",
    defaultVisible: false,
    renderTh: () => (
      <th key="assigned_role" className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[140px]">
        Assigned (Role)
      </th>
    ),
    renderTd: (lead, ctx) => {
      const display = lead.assigned_to ? (ctx.roleMap?.[lead.assigned_to] ?? null) : null;
      return (
        <td key="assigned_role" className="px-3 py-1.5 text-sm font-normal text-[#787871]">
          {display ? display : <span className="text-gray-400">—</span>}
        </td>
      );
    },
  },

  // ── package (travel_agency only)
  {
    key: "package",
    label: "Package",
    group: "industry",
    industries: ["travel_agency"],
    defaultVisible: true,
    thClassName: "hidden md:table-cell",
    tdClassName: "hidden md:table-cell",
    renderTh: () => (
      <th key="package" className="px-3 py-2 text-left text-xs font-medium text-gray-600 hidden md:table-cell min-w-[120px]">
        Package
      </th>
    ),
    renderTd: (lead, ctx) => {
      const name = lead.entity_id ? (ctx.entityMap[lead.entity_id] ?? "—") : (
        <span className="text-gray-400">Custom trip</span>
      );
      return (
        <td key="package" className="px-3 py-1.5 text-sm text-[#787871] hidden md:table-cell">
          {name}
        </td>
      );
    },
  },

  // ── archived_from_stage — the stage(list) the lead was in when archived
  {
    key: "archived_from_stage",
    label: "Stage",
    group: "standard",
    defaultVisible: false,
    renderTh: () => (
      <th key="archived_from_stage" className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[110px]">
        Stage
      </th>
    ),
    renderTd: (lead, ctx) => {
      const list = lead.archived_from_list_id
        ? (ctx.leadLists ?? []).find((l) => l.id === lead.archived_from_list_id)
        : null;
      return (
        <td key="archived_from_stage" className="px-3 py-1.5 text-sm font-normal text-[#787871]">
          {list?.name || <span className="text-gray-400">—</span>}
        </td>
      );
    },
  },

  // ── archived_from_status — the pipeline status the lead held when archived
  {
    key: "archived_from_status",
    label: "Status",
    group: "standard",
    defaultVisible: false,
    renderTh: () => (
      <th key="archived_from_status" className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[110px]">
        Status
      </th>
    ),
    renderTd: (lead, ctx) => {
      const slug = lead.archived_from_status;
      const name = slug
        ? (ctx.stages.find((s) => s.slug === slug)?.name ?? humanizeKey(slug))
        : null;
      return (
        <td key="archived_from_status" className="px-3 py-1.5 text-sm font-normal text-[#787871]">
          {name || <span className="text-gray-400">—</span>}
        </td>
      );
    },
  },

  // ── archived_by — who moved the lead into the archive
  {
    key: "archived_by",
    label: "Archived By",
    group: "standard",
    defaultVisible: false,
    renderTh: () => (
      <th key="archived_by" className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[120px]">
        Archived By
      </th>
    ),
    renderTd: (lead, ctx) => {
      const email = lead.archived_by ? ctx.memberMap[lead.archived_by] : null;
      const name = lead.archived_by ? ctx.memberNames?.[lead.archived_by] : null;
      return (
        <td key="archived_by" className="px-3 py-1.5 text-sm font-normal text-[#787871]">
          {email ? (name || email.split("@")[0]) : <span className="text-gray-400">—</span>}
        </td>
      );
    },
  },

  // ── archived_at — when the lead was archived
  {
    key: "archived_at",
    label: "Archived Date",
    group: "standard",
    defaultVisible: false,
    renderTh: () => (
      <th key="archived_at" className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[90px]">
        Archived Date
      </th>
    ),
    renderTd: (lead) => (
      <td key="archived_at" className="px-3 py-1.5 text-sm font-normal text-[#787871]">
        {lead.archived_at ? formatDate(lead.archived_at) : <span className="text-gray-400">—</span>}
      </td>
    ),
  },

];

// ─── Public API ────────────────────────────────────────────────────────────────

/**
 * Returns the ordered column catalog for a given industry.
 * Static columns are filtered by their `industries` gate (if any).
 * Custom-field columns (`cf:<key>`) are appended before actions.
 */
export function getLeadColumns(
  industryId: string | null | undefined,
  customFieldKeys: string[] = [],
  maxBranches = 1,
): LeadColumn[] {
  const staticCols = STATIC_COLUMNS.filter((col) => {
    if (col.key === "branch") return maxBranches > 1;
    if (col.notIndustries && industryId != null && col.notIndustries.includes(industryId)) return false;
    if (!col.industries) return true;
    return industryId != null && col.industries.includes(industryId);
  });

  // "field_of_study" and "countries" were promoted to real leads columns
  // (field_of_study, destinations — migration 059/087), but older leads may
  // still only have the value in custom_fields. Prefer the real column so
  // current write paths (check-in, add-lead) show up; fall back to the
  // legacy custom_fields value so old data isn't hidden.
  //
  // Both values run through the same destination-normalize.ts cleanup the
  // "Destination" column (below) and the lead detail sidebar already apply —
  // this custom-field fallback column was the one place in the app that
  // still rendered the raw, un-decoration-stripped value (found 2026-09-07,
  // client-reported flag-emoji duplicates in the Destinations filter).
  const PROMOTED_CF_VALUE: Record<string, (lead: Lead) => string> = {
    field_of_study: (lead) => normalizeFieldOfStudy(lead.field_of_study) ?? "",
    countries: (lead) => (lead.destinations ? normalizeDestinations(lead.destinations) : []).join(", "),
  };

  const customCols: LeadColumn[] = customFieldKeys.map((key) => {
    const promoted = PROMOTED_CF_VALUE[key];
    return {
      key: `cf:${key}`,
      label: humanizeKey(key),
      group: "custom" as const,
      defaultVisible: false,
      renderTh: () => (
        <th key={`cf:${key}`} className="px-3 py-2 text-left text-xs font-medium text-gray-600 min-w-[120px]">
          {humanizeKey(key)}
        </th>
      ),
      renderTd: (lead) => (
        <td key={`cf:${key}`} className="px-3 py-1.5 text-sm font-normal text-[#787871]">
          {(promoted?.(lead) || String(lead.custom_fields?.[key] ?? "")) || <span className="text-gray-400">—</span>}
        </td>
      ),
    };
  });

  return [...staticCols, ...customCols];
}

/**
 * Returns the keys that should be visible by default for a given industry.
 * Matches today's hardcoded column set exactly.
 */
export function getDefaultVisibleKeys(industryId: string | null | undefined, maxBranches = 1): string[] {
  const cols = getLeadColumns(industryId, [], maxBranches);
  const keys = cols.filter((c) => c.defaultVisible).map((c) => c.key);
  if (industryId === "education_consultancy" && !keys.includes("display_id")) {
    keys.splice(1, 0, "display_id"); // insert after name column
  }
  return keys;
}

function humanizeKey(key: string): string {
  return key
    .replace(/_/g, " ")
    .replace(/\b\w/g, (c) => c.toUpperCase());
}
