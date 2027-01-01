"use client";

import Link from "next/link";
import { HIDDEN_CUSTOM_KEYS, shownCustomFields } from "@/lib/leads/hidden-custom-fields";
import { PageTitle } from "@/components/ui/page-title";
import { stageDotColor } from "@/components/dashboard/leads/table/stage-color";
import { matchesCollaboratorFilter } from "@/lib/leads/collaborator-filter";
import { countSuffix, isOfferedByCount, sortByCountDesc, formerCollaboratorOptions, holderLabel, type FacetOptionLike } from "@/lib/leads/facet-labels";
import { useState, useMemo, useEffect, useRef, useCallback, cloneElement, isValidElement, type ReactElement, type ReactNode, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react";
import { useRouter } from "next/navigation";
import dynamic from "next/dynamic";
import type { ViewMode } from "@/components/dashboard/view-toggle";
import { writeView } from "@/lib/view-param";
import { isLeadsToolbarV2 } from "@/lib/leads/toolbar-v2";
import { isNewLeadsStage } from "@/lib/leads/master-exclusion";
import type { LeadsBoardConfig } from "@/components/dashboard/leads/board-config";
import { PipelineSettingsModal } from "@/components/pipeline/PipelineSettingsModal";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { FilterMenu, FilterChips, type FilterDef } from "@/components/ui/filter-menu";
import { TOOLBAR_BTN } from "@/components/dashboard/leads/toolbar-btn";
// Advanced filters (Phase 3, docs/ADVANCED-FILTERS-BRIEF.md) — flag-gated via
// NEXT_PUBLIC_ADVANCED_FILTERS. The legacy FilterMenu/FilterChips imports above
// stay as the flag-off fallback; see their @deprecated JSDoc.
import { AdvancedFilterBar, DEFAULT_MAX_CONDITIONS } from "@/components/filters/advanced-filter-bar";
// Leads toolbar v2 (EDGEX-116): new layout lives in its own folder; this file only feeds it state.
import { LeadsToolbar } from "@/components/dashboard/leads/toolbar/leads-toolbar";
import type { CountLoader, OptionContext } from "@/components/filters/toolbar/condition-body";
import { leadSuggestionLoader } from "@/components/dashboard/lead-value-suggestions";
import { fetchLeadCount, treeWithoutField } from "@/components/dashboard/leads/toolbar/lead-count";
import { CTRL, CTRL_BORDERED } from "@/components/filters/toolbar/tokens";
import { LEADS_V2_DEFAULT_SORT } from "@/lib/leads/default-sort";
import { SortControl } from "@/components/dashboard/leads/toolbar/sort-control";
import { AddFilterButton } from "@/components/filters/add-filter-button";
import { SavedFiltersMenu } from "@/industries/education-consultancy/features/saved-lead-filters/components/saved-filters-menu";
import { useFilterOptions } from "@/components/filters/use-filter-options";
import { addOrMergeCondition } from "@/components/filters/condition-defaults";
import { SYNTHETIC_STAGE_ID, stageTabEdit } from "@/components/dashboard/leads/stage-tab-edit";
import type { FilterCondition, FilterTree } from "@/lib/filters/types";
import type { FilterOption } from "@/components/filters/types";
import { useAdvancedFilters } from "@/lib/filters/use-advanced-filters";
import { HEARD_FROM_OPTIONS } from "@/lib/filters/heard-from";
import { leadFields } from "@/lib/filters/registry/leads";
import { encodeFilterTree, isEmptyTree } from "@/lib/filters/serialize";
import type { CompileCtx } from "@/lib/filters/types";

// Shared list/page title style — keep every leads-family heading (All Leads, Pre-qualified,
// New Leads (Unrouted), Contacts, Leads Organise, ...) on one consistent size.
export const PAGE_HEADING_CLASSNAME = "shrink-0 mb-4 pr-6";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogKeyHint,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  DownloadIcon,
  UploadIcon,
  MagnifyingGlassIcon,
  TrashIcon,
  UsersIcon,
  GlobeIcon,
  CalendarIcon,
  ArrowsDownUpIcon,
  ArrowUpIcon,
  ArrowDownIcon,
  XIcon,
  CaretLeftIcon,
  CaretRightIcon,
  PlusIcon,
  UserPlusIcon,
  TagIcon,
  GitMergeIcon,
  BriefcaseIcon,
  ColumnsIcon,
  DotsThreeIcon,
  PencilSimpleIcon,
  EyeIcon,
  BuildingsIcon,
  ArchiveIcon,
  ArrowCounterClockwiseIcon,
  ArrowCircleUpIcon,
  GitBranchIcon,
  SlidersHorizontalIcon,
  CaretDownIcon,
} from "@/components/icons";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { BulkEnrollDialog } from "@/industries/_shared/features/outreach/ui/bulk-enroll-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { PROSPECT_INDUSTRIES } from "@/industries/it-agency/leads/prospect-industries";
import { toast } from "sonner";
import { moveErrorMessage } from "@/lib/leads/gate-error";
import { AddLeadSheet } from "@/components/dashboard/add-lead-sheet";
import { LeadPreviewSlot } from "@/components/dashboard/leads/preview-slot";
import { RecordPreview } from "@/industries/education-consultancy/features/record-preview/record-preview";
import { ARCHIVE_REASONS } from "@/lib/leads/archive-reasons";
import { writeLeadNav } from "@/industries/education-consultancy/features/lead-detail/lib/lead-nav";
import type { StageChoice } from "@/industries/education-consultancy/features/record-preview/stage-picker";
import { navState } from "@/industries/education-consultancy/features/record-preview/lib/nav";
import { MergeDialog } from "@/components/dashboard/lead/merge-dialog";
import { getLeadFullName, getLeadInitials } from "@/components/dashboard/lead/lead-name";
import type { Lead, LeadList, PipelineStage, UserRole, TenantEntity, Branch } from "@/types/database";
import { useBadgeCounts } from "@/hooks/use-badge-counts";
import {
  getLeadColumns,
  getDefaultVisibleKeys,
  isCallbackDue,
  followUpBadgeLabel,
  FALLBACK_FOLLOW_UP_STALE_DAYS,
  type LeadColumn,
  type LeadColumnCtx,
} from "@/components/dashboard/leads/columns-registry";
import { loadColumnPrefs, saveColumnPrefs, clearColumnPrefs } from "@/lib/leads/column-prefs";
import { SORT_FIELD_TO_API, COLUMN_SORT_FIELD, DESC_FIRST_SORT_FIELDS, HEADER_SORT_LABELS, type SortField } from "@/lib/leads/sort-fields";
import { STAGE_FRONTLINE, allowedAssigneePositionsForStage } from "@/lib/leads/stage-assignee-positions";
import { buildIntakeTermOptions } from "@/lib/intake-options";
import { ColumnManagerDialog } from "@/components/dashboard/leads/column-manager-dialog";
import { assignGroup, roleLabel } from "@/components/dashboard/leads/table/assign-groups";
import { LeadsGrid, countCounsellors } from "@/components/dashboard/leads/table/leads-grid";
import { ColumnsPopover } from "@/components/dashboard/leads/table/columns-popover";
import { BulkBar, getBulkBarActions } from "@/components/dashboard/leads/table/bulk-bar";
import { CommandDialog, type CommandItem } from "@/components/dashboard/leads/table/command-dialog";
import { normaliseLeadTag } from "@/lib/leads/tags";
import { GridEmptyState, emptyVariant } from "@/components/dashboard/leads/table/grid-empty-state";
import { GridPagination } from "@/components/dashboard/leads/table/grid-pagination";
import { attachV2, v2DefaultKeysFor } from "@/components/dashboard/leads/table/v2-columns";
import { useLeadApplicationSummaries } from "@/industries/education-consultancy/features/application-tracking/hooks/use-lead-application-summaries";
import { EDUCATION_COLUMN_KEY_ALIASES } from "@/lib/leads/column-key-aliases";
import { sourceDisplayLabel, sourceLabelMaps } from "@/lib/leads/source-options";
import { useLeadSourceOptions } from "@/industries/education-consultancy/features/student-record/components/use-lead-source-options";
import { clearGridPrefs, defaultPrefs, loadGridPrefs, saveGridPrefs, type GridPrefs } from "@/components/dashboard/leads/table/grid-prefs";
import { POSITION_ROUTE_MAP_WITH_ADMIN } from "@/industries/education-consultancy/features/new-leads-triage/position-routing";
import { DESTINATION_SYNONYM_KEYS } from "@/lib/leads/destination-normalize";
import { useEduTaxonomy } from "@/hooks/use-edu-taxonomy";
import { DEFAULT_FOLLOW_UP_STALE_DAYS } from "@/industries/education-consultancy/features/team-performance/lib/thresholds";
import { LIST_PAGE_FRAME } from "@/components/dashboard/list-page-frame";

type SortDirection = "asc" | "desc";



interface TeamMember {
  user_id: string;
  email: string;
  role: string;
  name: string;
  canEditLeads?: boolean;
}

interface LeadsTableProps {
  /** Full lead set (legacy mode) OR first page only (serverPaginated mode) — see
   *  `serverPaginated` below. */
  leads: Lead[];
  /** Opts into server-side pagination/search/sort/status (LEADS-SERVER-PAGINATION-BRIEF):
   *  `leads` becomes just the first page, subsequent pages/search/sort/status are fetched
   *  from GET /api/v1/leads, and `initialTotal` becomes required. Defaults to false so
   *  the other two LeadsTable consumers (Contacts, leads-organise — out of scope for that
   *  brief, has its own separate one) keep their exact pre-existing "load everything,
   *  filter/sort/paginate client-side" behavior unchanged. */
  serverPaginated?: boolean;
  /** The Contacts page: lists "other" people through the same API (`contacts=1`). */
  contactsView?: boolean;
  initialPageSize?: number;
  /** Required when serverPaginated. Exact count of leads matching the initial (unfiltered-
   *  by-toolbar) view, from the same server query that produced `leads`. Seeds pagination
   *  before the first client fetch. */
  initialTotal?: number;
  memberMap?: Record<string, string>;
  memberNames?: Record<string, string>;
  /** lead_id -> collaborator user_ids (assignee + anyone ever assigned). Powers the Collaborators filter. */
  leadCollaborators?: Record<string, string[]>;
  stages?: PipelineStage[];
  formMap?: Record<string, string>;
  role?: UserRole;
  tenantId?: string;
  teamMembers?: TeamMember[];
  entities?: TenantEntity[];
  entityLabel?: string;
  currentUserId?: string;
  industryId?: string | null;
  branches?: Branch[];
  maxBranches?: number;
  selectedBranchId?: string | null;
  userBranchId?: string | null;
  leadLists?: LeadList[];
  roleMap?: Record<string, string>;
  positionSlugMap?: Record<string, string | null>;
  extraDefaultVisibleKeys?: string[];
  isStagingView?: boolean;
  viewMode?: "trash" | "archived" | "normal";
  intakeListId?: string | null;
  canExport?: boolean;
  /** Current user's position-derived edit capability; gates the Add lead button. */
  canEditLeads?: boolean;
  /** Pre-filtered assignable members for the Assigned-To dropdowns. Full teamMembers used for display. */
  assignableMembers?: TeamMember[];
  memberBranchMap?: Record<string, string>;
  /** Slug of the currently active list; enables the Kanban toggle. */
  activeListSlug?: string | null;
  /** Id of the currently active list, when it's a visible stage (not staging/archive) —
   *  pre-selects Add-Lead's Stage dropdown so the new lead lands where the creator is looking. */
  defaultListId?: string;
  /** When set, Add lead locks the Stage to this list (the active page). */
  lockedList?: { id: string; name: string; is_archive: boolean };
  /** it_agency funnel key when viewing a whole funnel (no single list active). */
  activeFunnelKey?: string | null;
  /** When true the active list (or funnel) has a pipeline/stages and can show kanban. */
  hasListPipeline?: boolean;
  /** EDGEX-216 (v2 toolbar only): present when the active list/funnel can show a Board; enables the Board | List
   * toggle and gives the board its column definitions. */
  boardConfig?: LeadsBoardConfig;
  /** EDGEX-216: the view the URL asked for (`?view=board|kanban` -> "board"). */
  initialView?: ViewMode;
  /** True for branch managers (leadScope==="team") — unlocks the Counselors filter. */
  isTeamScoped?: boolean;
  /** All pipeline lists (non-archive, non-staging) — used for assignAutoListId routing regardless of position access. */
  allLeadLists?: LeadList[];
  /** Current user's position slug — threaded to AddLeadSheet for the education assignment cascade. */
  currentUserPositionSlug?: string | null;
  /** it_agency Sales Leads "no next task" flag — lead IDs with at least one open task. */
  openTaskLeadIds?: Set<string>;
  /** When true, hides Add lead regardless of role/isTeamScoped — e.g. Contacts, where AddLeadSheet
   * always creates a "student" lead, which would mistag a walk-in and make it vanish from this
   * "other"-tagged view. */
  disableAddLead?: boolean;
  /** When true, hides the Tag filter — e.g. Contacts, where every row is already tagged "other". */
  hideTagFilter?: boolean;
  /** Keys to drop from the computed default-visible set — e.g. Contacts drops "lead_type"/"status"
   * (pipeline-only controls that don't apply to other-tagged walk-ins). */
  excludeDefaultVisibleKeys?: string[];
  /** Namespaces the "Edit columns" localStorage prefs so this view's column choices don't bleed
   * into/from other LeadsTable consumers sharing the same tenant+user (e.g. "contacts"). */
  columnPrefsScope?: string;
  /** Page title (e.g. "Raw", "Contacts"), rendered above the toolbar. Owned by LeadsTable (rather
   * than the calling page) so the Preview panel — a flex sibling of this whole column — can span
   * the full height of the content area instead of being pushed down by a title rendered above it. */
  pageHeading?: string;
  /** Full override for the pageHeading's className — each consumer had its own spacing (e.g.
   * Contacts' tighter mb-1 vs Leads' mb-4, or Leads' extra pl-4/pt-4 for its full-bleed <main>). */
  pageHeadingClassName?: string;
  /** Optional subtitle under pageHeading — e.g. Contacts' "Walk-in visitors tagged as Other". */
  pageSubheading?: string;
  /** Extra content between the heading and the toolbar — e.g. leads-organise's ReconciliationPanel. */
  beforeTable?: ReactNode;
  /** Team & Lead Performance's tenant-configurable stale threshold (days) — powers the
   *  "Follow-up needed" row badge (education_consultancy only). Defaults to
   *  DEFAULT_FOLLOW_UP_STALE_DAYS when omitted, same as resolveThresholds(). */
  followUpStaleDays?: number;
}

// Maps a position slug to the list slug a lead should move to when assigned to that position (New Leads triage only).
const POSITION_ROUTE_MAP = POSITION_ROUTE_MAP_WITH_ADMIN;

const MIN_COLUMN_WIDTH = 60;

// Superseded by the real `destinations` column (consolidated 2026-07-25) — these 8
// custom_fields keys were different forms' names for the same "study destination"
// question. Still present in old leads' custom_fields (data, not schema), but no
// longer worth surfacing as separate pickable columns now that the real column exists.
const LEGACY_DESTINATION_KEYS = new Set<string>(DESTINATION_SYNONYM_KEYS);

// A manually-resized column is pinned to a single line and clipped with an ellipsis at the
// boundary — like Excel/Sheets/Airtable — instead of spilling its text into the next column.
// Only applied once the user has actually dragged that column; untouched columns are unaffected.
function resizedCellStyle(base: CSSProperties | undefined, width: number): CSSProperties {
  return {
    ...base,
    width,
    maxWidth: width,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  };
}

// Wraps a registry-rendered <th> with a drag handle on its right edge and (once resized) an
// explicit width — lets columns be resized without every column definition in
// columns-registry.tsx knowing about resizing.
function withResizableTh(
  col: LeadColumn,
  ctx: LeadColumnCtx,
  width: number | undefined,
  onResizeStart: (e: ReactMouseEvent<HTMLSpanElement>, key: string) => void,
  // Present only for a column that can be sorted by header click (see COLUMN_SORT_FIELD).
  sort?: { active: boolean; direction: SortDirection; onClick: () => void },
): ReactNode {
  const thElement = col.renderTh(ctx);
  if (!isValidElement(thElement)) return thElement;
  const props = thElement.props as { className?: string; style?: CSSProperties; children?: ReactNode };
  const SortIcon = !sort?.active ? ArrowsDownUpIcon : sort.direction === "asc" ? ArrowUpIcon : ArrowDownIcon;
  return cloneElement(thElement as ReactElement<Record<string, unknown>>, {
    className: `${props.className ?? ""} relative`,
    style: width ? resizedCellStyle(props.style, width) : props.style,
    ...(sort ? { "aria-sort": sort.active ? (sort.direction === "asc" ? "ascending" : "descending") : "none" } : {}),
    children: (
      <>
        {sort ? (
          <button
            type="button"
            onClick={sort.onClick}
            title={`Sort by ${col.label}`}
            className="group inline-flex items-center gap-1 text-left hover:text-gray-900"
          >
            {props.children}
            <SortIcon
              className={`h-3 w-3 shrink-0 transition-opacity ${sort.active ? "text-gray-900 opacity-100" : "opacity-0 group-hover:opacity-60"}`}
              aria-hidden
            />
          </button>
        ) : (
          props.children
        )}
        <span
          onMouseDown={(e) => onResizeStart(e, col.key)}
          className="absolute right-0 top-0 h-full w-1.5 -mr-0.5 cursor-col-resize select-none touch-none z-10 hover:bg-blue-400/50 active:bg-blue-500/60"
        />
      </>
    ),
  });
}

// Mirrors a resized column's width (and single-line ellipsis clipping) onto its <td> so body
// cells line up with the header and never overflow into the neighboring column.
function withResizedTd(tdElement: ReactNode, width: number | undefined): ReactNode {
  if (!width || !isValidElement(tdElement)) return tdElement;
  const props = tdElement.props as { style?: CSSProperties };
  return cloneElement(tdElement as ReactElement<Record<string, unknown>>, {
    style: resizedCellStyle(props.style, width),
  });
}

// Extracted so the identical popover can render in two different toolbar
// slots — row 1 (legacy/flag-off) or the new filters+sort row (advanced
// mode) — without duplicating the JSX.
// follow_up_needed is a fixed-direction signal (stalest first) mirroring the field
// registry's sortNullsFirst rule — force ascending on selection so the default read
// matches that rule instead of inheriting whatever direction was left over from a
// previous field.
const ASC_ONLY_SORT_FIELDS = new Set<SortField>(["follow_up_needed"]);

function SortPopover({
  sortField,
  sortDirection,
  setSortField,
  setSortDirection,
  industryId,
  align = "start",
  extended = false,
}: {
  sortField: SortField;
  sortDirection: "asc" | "desc";
  setSortField: (field: SortField) => void;
  setSortDirection: (direction: "asc" | "desc") => void;
  industryId?: string | null;
  align?: "start" | "end";
  /** Server-paginated lists only: also list the column-header sorts (legacy client-side lists can't sort by them). */
  extended?: boolean;
}) {
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" className={TOOLBAR_BTN}>
          <ArrowsDownUpIcon className="h-3 w-3 shrink-0" />
          Sort
        </button>
      </PopoverTrigger>
      <PopoverContent align={align} className="w-72 p-4">
        <div className="space-y-4">
          <p className="text-sm font-medium">Sort by</p>
          <div className="flex items-center gap-2">
            {/* Field selector */}
            <Select
              value={sortField}
              onValueChange={(v) => {
                const field = v as SortField;
                setSortField(field);
                if (ASC_ONLY_SORT_FIELDS.has(field)) setSortDirection("asc");
              }}
            >
              <SelectTrigger className="flex-1 h-9">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="activity">Last activity</SelectItem>
                <SelectItem value="created">Date created</SelectItem>
                <SelectItem value="updated">Last updated</SelectItem>
                <SelectItem value="name">Name</SelectItem>
                <SelectItem value="email">Email</SelectItem>
                {industryId === "education_consultancy" && (
                  <SelectItem value="follow_up_needed">Follow-up needed</SelectItem>
                )}
                {extended &&
                  HEADER_SORT_LABELS.map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
            {/* Direction toggle */}
            <div className="flex rounded-md border shrink-0">
              <button
                type="button"
                onClick={() => setSortDirection("desc")}
                className={`px-3 py-2 text-xs font-medium transition-colors whitespace-nowrap ${
                  sortDirection === "desc" ? "bg-primary text-primary-foreground" : "bg-background hover:bg-muted"
                }`}
              >
                Z→A
              </button>
              <button
                type="button"
                onClick={() => setSortDirection("asc")}
                className={`px-3 py-2 text-xs font-medium transition-colors border-l whitespace-nowrap ${
                  sortDirection === "asc" ? "bg-primary text-primary-foreground" : "bg-background hover:bg-muted"
                }`}
              >
                A→Z
              </button>
            </div>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// EDGEX-216: the Board view's columns. Loaded on demand so the list view's bundle doesn't carry dnd-kit.
const BoardLoading = () => <div className="flex-1 animate-pulse bg-muted/20" aria-hidden="true" />;
const EmbeddedKanbanBoard = dynamic(() => import("@/components/pipeline/KanbanBoard").then((m) => m.KanbanBoard), { ssr: false, loading: BoardLoading });
const EmbeddedFunnelBoard = dynamic(() => import("@/components/dashboard/leads/funnel-kanban-board").then((m) => m.FunnelKanbanBoard), { ssr: false, loading: BoardLoading });

export function LeadsTable({
  leads,
  serverPaginated = false,
  contactsView = false,
  initialPageSize = 25,
  initialTotal,
  memberMap = {},
  memberNames = {},
  leadCollaborators = {},
  stages = [],
  formMap = {},
  role = "viewer",
  tenantId = "",
  teamMembers = [],
  entities = [],
  entityLabel,
  currentUserId = "",
  industryId,
  branches = [],
  maxBranches = 1,
  selectedBranchId = null,
  userBranchId = null,
  leadLists = [],
  roleMap,
  positionSlugMap,
  extraDefaultVisibleKeys = [],
  isStagingView = false,
  viewMode = "normal",
  intakeListId = null,
  canExport = false,
  canEditLeads,
  assignableMembers,
  memberBranchMap = {},
  activeListSlug = null,
  defaultListId,
  lockedList,
  activeFunnelKey = null,
  hasListPipeline = false,
  boardConfig,
  initialView = "list",
  isTeamScoped = false,
  allLeadLists,
  currentUserPositionSlug = null,
  openTaskLeadIds,
  disableAddLead = false,
  hideTagFilter = false,
  excludeDefaultVisibleKeys = [],
  columnPrefsScope,
  pageHeading,
  pageHeadingClassName = PAGE_HEADING_CLASSNAME,
  pageSubheading,
  beforeTable,
  followUpStaleDays = DEFAULT_FOLLOW_UP_STALE_DAYS,
}: LeadsTableProps) {
  const router = useRouter();
  const showTags = industryId === "education_consultancy" && !hideTagFilter;
  const CHUNK_SIZE = 100;
  const [localLeads, setLocalLeads] = useState(leads);
  // Total matching the CURRENT primary filter set (list/funnel/status/search/sort),
  // from the server's exact count — not localLeads.length, which is just one page.
  // Legacy (non-serverPaginated) mode never reads this state; effectiveTotal below
  // uses filtered.length instead, since `leads` there already holds everything.
  const [total, setTotal] = useState(initialTotal ?? leads.length);
  const [tableLoading, setTableLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<string>("all");

  // Reset status filter when switching lists so a stale status doesn't hide all rows.
  useEffect(() => {
    setStatusFilter("all");
  }, [activeListSlug, activeFunnelKey]);

  // Debounce search 300ms and let the fetch effect below cancel any in-flight request
  // on a newer keystroke — otherwise every keystroke would fire its own server query
  // against up to ~17k rows (LEADS-SERVER-PAGINATION-BRIEF non-negotiable #4).
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    searchDebounceRef.current = setTimeout(() => setDebouncedSearch(search), 300);
    return () => {
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    };
  }, [search]);

  const [formFilter, setFormFilter] = useState<string>("all");
  const [counselorFilter, setCounselorFilter] = useState<string[]>([]);
  const [collaboratorFilter, setCollaboratorFilter] = useState<string[]>([]);
  const [sourceFilter, setSourceFilter] = useState<string[]>([]);
  const [tagFilter, setTagFilter] = useState<string>("all");
  const [createdFilter, setCreatedFilter] = useState<string>("all");
  const [prospectIndustryFilter, setProspectIndustryFilter] = useState<string>("all");

  // Advanced filters (Phase 3) — the field registry doesn't read `ctx` today
  // (see registry/leads.ts's `void ctx`), so a fixed stub is safe and keeps
  // this memo stable across renders regardless of wall-clock time.
  const advancedFilterRegistry = useMemo(
    () => leadFields({ tz: "UTC", now: new Date(0), industryId: industryId ?? null, permissions: {} } satisfies CompileCtx),
    [industryId]
  );
  // Scopes cross-navigation filter persistence (see use-advanced-filters.ts)
  // per tenant + user + list/funnel, so e.g. a "Prospects" filter doesn't
  // reappear under "Qualified", and one tenant/user's saved filter can never
  // leak to another on a shared browser. null (no tenantId/currentUserId yet,
  // e.g. still loading) opts out of persistence for that render — never
  // saves/restores under an empty-string key.
  const advancedFiltersPersistKey =
    tenantId && currentUserId ? `${tenantId}:${currentUserId}:${activeListSlug ?? activeFunnelKey ?? "all"}` : null;
  const advancedFilters = useAdvancedFilters(advancedFilterRegistry, advancedFiltersPersistKey);
  const advancedFiltersEnabled = process.env.NEXT_PUBLIC_ADVANCED_FILTERS === "1";
  const advancedFilterActive = advancedFiltersEnabled && !isEmptyTree(advancedFilters.tree);
  // Leads toolbar + grid v2 (EDGEX-116/117): education_consultancy with advanced filters on. Every
  // other consumer of this table (Contacts, leads-organise, other industries) keeps the legacy UI.
  const useToolbarV2 = isLeadsToolbarV2(industryId);

  // Stage filter <-> current list-tab sync. `activeListSlug` is route-level SCOPE
  // (page.tsx's `?list=`), not a `?f=` condition — but it should look and act like
  // one. While a tab is locked and the tree has no real "stage" condition of its
  // own yet, `displayFilterTree` shows a synthetic one mirroring the tab; it never
  // reaches `?f=` unless the user actually edits it into something that isn't
  // exactly "this one tab" (see handleAdvancedFilterChange below), at which point a
  // single-list route can no longer represent it and the tab lock is dropped.
  const activeStageList = useMemo(
    // Trash/Archive are special cross-cutting views, not part of the Stage
    // tab-switching model (Pre-qualified/Qualified/…) — no synthetic chip there.
    () => (viewMode === "normal" && activeListSlug ? (leadLists.find((l) => l.slug === activeListSlug) ?? null) : null),
    [viewMode, activeListSlug, leadLists]
  );
  // EDGEX-239: the UI shows `displayTree` (ticks appear at once); data code keeps the URL `tree`.
  const realStageCondition = useMemo(
    () => advancedFilters.displayTree.conditions.find((c) => c.field === "stage") ?? null,
    [advancedFilters.displayTree]
  );
  const displayFilterTree: FilterTree = useMemo(() => {
    if (!activeStageList || realStageCondition) return advancedFilters.displayTree;
    return {
      ...advancedFilters.displayTree,
      conditions: [
        ...advancedFilters.displayTree.conditions,
        { id: SYNTHETIC_STAGE_ID, field: "stage", op: "is", value: activeStageList.id },
      ],
    };
  }, [activeStageList, realStageCondition, advancedFilters.displayTree]);
  // Row 2 (the chip strip) should show up whenever there's something to show —
  // a real `?f=` filter OR the synthetic current-tab chip — unlike
  // `advancedFilterActive` above, which stays narrowly "a real filter is set"
  // because it also gates the mount-time SSR-resync skip (see the effect below);
  // broadening that one would wrongly skip the resync on every plain tab visit.
  const showAdvancedFilterChips = advancedFiltersEnabled && (!isEmptyTree(advancedFilters.displayTree) || !!activeStageList);

  // The one handler every filter-tree edit routes through while a tab is locked
  // (chip edits AND "+ Add filter" both call this — see handleAddAdvancedFilter
  // below). Anything that isn't EXACTLY "this one tab, single value" can't be
  // represented by the locked route, so it drops `list` and lands on All Leads,
  // carrying every condition (the edited Stage one included) forward untouched.
  // Never auto-enters a different tab on its own — entering a tab is always a
  // manual sidebar click.
  function handleAdvancedFilterChange(next: FilterTree) {
    if (!activeStageList) {
      advancedFilters.setTree(next);
      return;
    }
    const { tree, leaveTab } = stageTabEdit(next, activeStageList.id);
    // `list` is read by the server page (activeListSlug), so leaving the tab must be a real navigation (EDGEX-259).
    advancedFilters.setTree(tree, leaveTab ? { deleteParams: ["list"], navigate: true } : undefined);
  }

  // EDGEX-146: the SSR `leads` prop -> localLeads sync lives below the fetch effect (it needs the
  // client view state: search/status/sort/page/filters).

  // EDGEX-122: initial sort comes from the shared constant the server first page also uses.
  const [sortField, setSortField] = useState<SortField>(
    () => (Object.keys(SORT_FIELD_TO_API) as SortField[]).find((f) => SORT_FIELD_TO_API[f] === LEADS_V2_DEFAULT_SORT.key) ?? "activity",
  );
  const [sortDirection, setSortDirection] = useState<SortDirection>(LEADS_V2_DEFAULT_SORT.direction);
  // Column-header click: the same column flips direction; a new column starts ascending (descending for dates/scores).
  const handleHeaderSort = useCallback(
    (field: SortField) => {
      if (field === sortField) {
        setSortDirection((d) => (d === "asc" ? "desc" : "asc"));
      } else {
        setSortField(field);
        setSortDirection(DESC_FIRST_SORT_FIELDS.has(field) ? "desc" : "asc");
      }
    },
    [sortField],
  );
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [assignDialogOpen, setAssignDialogOpen] = useState(false);
  // EDGEX-127: the three bulk actions share one command dialog; which one is open (null = none).
  const [bulkPalette, setBulkPalette] = useState<null | "stage" | "assign" | "tag">(null);
  const [tagOptions, setTagOptions] = useState<Array<{ tag: string; count: number | null }> | null>(null);
  const [tagBusy, setTagBusy] = useState(false);
  const [mergeDialogOpen, setMergeDialogOpen] = useState(false);
  // Outreach bulk enroll (OUTREACH-BULK-ENROLL-BRIEF.md): the selected leads (or "all matching" via selectAllMatching) -> a sequence.
  const [bulkEnrollOpen, setBulkEnrollOpen] = useState(false);
  const hasOutreach = getFeatureAccess(industryId ?? null, FEATURES.OUTREACH);
  const hasSavedLeadFilters = advancedFiltersEnabled && getFeatureAccess(industryId ?? null, FEATURES.SAVED_LEAD_FILTERS);
  const [isAssigning, setIsAssigning] = useState(false);
  const [assignTo, setAssignTo] = useState<string>("");
  // Staging (Leads Organise) only — Branch + Stage are required to leave staging via
  // Assign; blank Assigned To falls back to the selected branch's manager (§4.2 fix).
  const [assignBranchId, setAssignBranchId] = useState<string>("");
  const [assignListId, setAssignListId] = useState<string>("");
  const [addLeadOpen, setAddLeadOpen] = useState(false);
  const [previewLeadId, setPreviewLeadId] = useState<string | null>(null);
  // EDGEX-149 record preview: tab/view name for "n of N in <view>", J/K across pages, refetch after a reassignment.
  const [activeViewLabel, setActiveViewLabel] = useState("All leads");
  const [previewRefresh, setPreviewRefresh] = useState(0);
  // Assign target when opened from the preview's Counsellor card: that one lead, WITHOUT touching the table selection.
  const [assignTargetIds, setAssignTargetIds] = useState<string[] | null>(null);
  const pendingPreviewEdge = useRef<{ edge: "first" | "last"; page: number; fromFirstId: string | null } | null>(null);
  const [stickyPreviewLead, setStickyPreviewLead] = useState<Lead | null>(null);
  const [branchAssignDialogOpen, setBranchAssignDialogOpen] = useState(false);
  const [assignToBranch, setAssignToBranch] = useState<string>("");
  const [isAssigningBranch, setIsAssigningBranch] = useState(false);
  const [moveListDialogOpen, setMoveListDialogOpen] = useState(false);
  const [moveListId, setMoveListId] = useState<string>("");
  const [moveArchiveReason, setMoveArchiveReason] = useState<string>("");
  const [isMoveList, setIsMoveList] = useState(false);
  const [moveAssignTo, setMoveAssignTo] = useState<string>("keep");
  // it_agency: Fit-Qualified → Sales Leads graduation reuses the move-to-list dialog/API.
  const [isGraduateMove, setIsGraduateMove] = useState(false);

  // Restore-from-Archive: require an explicit Stage + Status pick before a lead leaves
  // Archived (RESTORE-FROM-ARCHIVE-BRIEF) — mirrors the move-to-list dialog above.
  const [restoreDialogOpen, setRestoreDialogOpen] = useState(false);
  const [restoreIds, setRestoreIds] = useState<string[]>([]);
  const [restoreMode, setRestoreMode] = useState<"previous" | "new">("new");
  const [restoreOriginListId, setRestoreOriginListId] = useState<string | null>(null);
  const [restoreOriginStageId, setRestoreOriginStageId] = useState<string | null>(null);
  const [restoreListId, setRestoreListId] = useState<string>("");
  const [restoreStageId, setRestoreStageId] = useState<string>("");
  const [restoreAssignTo, setRestoreAssignTo] = useState<string>("keep");
  const [isRestoring, setIsRestoring] = useState(false);

  // Column resize (session-only — drag handle lives in the header, width mirrors onto <td>s).
  // "name" is seeded with a default: under table-layout:auto a column whose cell content is
  // overflow-hidden (TruncatedText) has an effective min-content width of 0, so with no width
  // pinned it gets starved by neighboring columns (e.g. long emails) and collapses instead of
  // sizing to fit typical names. A pinned default gives it the same fixed-width-then-ellipsis
  // behavior as a manually resized column, and the user can still drag it wider.
  const [columnWidths, setColumnWidths] = useState<Record<string, number>>({ name: 200 });
  const columnResizeRef = useRef<{ key: string; startX: number; startWidth: number } | null>(null);

  const handleColumnResizeStart = useCallback((e: ReactMouseEvent<HTMLSpanElement>, key: string) => {
    e.preventDefault();
    e.stopPropagation();
    const th = e.currentTarget.parentElement as HTMLElement | null;
    const startWidth = th?.getBoundingClientRect().width ?? 150;
    columnResizeRef.current = { key, startX: e.clientX, startWidth };
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  }, []);

  useEffect(() => {
    function onMouseMove(e: MouseEvent) {
      const drag = columnResizeRef.current;
      if (!drag) return;
      const nextWidth = Math.max(MIN_COLUMN_WIDTH, drag.startWidth + (e.clientX - drag.startX));
      setColumnWidths((prev) => (prev[drag.key] === nextWidth ? prev : { ...prev, [drag.key]: nextWidth }));
    }
    function onMouseUp() {
      if (!columnResizeRef.current) return;
      columnResizeRef.current = null;
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    }
    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
    return () => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
    };
  }, []);

  // EDGEX-281: New Leads is a stage of All leads, but assigning from it is still one step (branch + stage + person) like the old Organize page.
  // Used ONLY by the Assign/Move dialogs; data, facets, client filters and bulk-bar gates keep using isStagingView.
  const routesInOneStep = isStagingView || (viewMode === "normal" && !!activeListSlug && isNewLeadsStage(industryId, { slug: activeListSlug }));

  // Smart suggestion — stable key derived from the staging list's id
  const stagingListId = routesInOneStep ? (localLeads[0]?.list_id ?? null) : null;
  const routeMemoryKey = stagingListId ? `leadsRoute:lastTarget:${stagingListId}` : null;

  // Pre-fill the Move-to-list dialog from localStorage when it opens (staging only)
  useEffect(() => {
    if (!moveListDialogOpen || !routesInOneStep || !routeMemoryKey) return;
    try {
      if (typeof window === "undefined") return;
      const raw = window.localStorage.getItem(routeMemoryKey);
      if (!raw) return;
      const saved = JSON.parse(raw) as { list_id?: string; assigned_to?: string | null };
      if (saved.list_id && leadLists.some((l) => l.id === saved.list_id)) {
        setMoveListId(saved.list_id);
      }
      if (saved.assigned_to && teamMembers.some((m) => m.user_id === saved.assigned_to)) {
        setMoveAssignTo(saved.assigned_to);
      }
    } catch {
      // localStorage unavailable or corrupt — ignore
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moveListDialogOpen]);

  // Pagination state
  const [currentPage, setCurrentPage] = useState(1);
  const [itemsPerPage, setItemsPerPage] = useState(initialPageSize);

  // ── Server-paginated data fetch (LEADS-SERVER-PAGINATION-BRIEF) ──────────────
  // Replaces "load all 16,898 rows, filter/sort/paginate client-side". Fires on any
  // filter-axis change (status, debounced search, sort, the seven secondary toolbar
  // filters, page, page size). List/funnel navigation is a real Next.js nav (page.tsx
  // re-renders with fresh `leads`/`initialTotal` props, picked up by the prop-sync
  // effect above) — not this effect's job. The secondary toolbar filters (form/
  // counselor/collaborator/source/tag/created/prospect industry) are sent as query
  // params and applied server-side (route.ts) — they used to run client-side over
  // whichever page happened to be loaded, which silently narrowed a "300 matching"
  // filter down to "2, because that's all that fit on this page"; fixed per review.
  const isFirstFetchRef = useRef(true);
  const prevSignatureRef = useRef("");
  const needsCountRef = useRef(false);
  // EDGEX-146: bumped after a successful bulk action to refetch the CURRENT view (same page/filters,
  // fresh exact count) — unlike a signature change, it never resets to page 1.
  const [reloadNonce, setReloadNonce] = useState(0);
  const reloadCurrentView = useCallback(() => {
    if (!serverPaginated) return;
    needsCountRef.current = true;
    setReloadNonce((n) => n + 1);
  }, [serverPaginated]);
  const fetchAbortRef = useRef<AbortController | null>(null);

  const buildFetchParams = useCallback(
    (page: number, pageSize: number, wantCount: boolean): URLSearchParams => {
      const params = new URLSearchParams();
      params.set("page", String(page));
      params.set("pageSize", String(pageSize));
      params.set("count", wantCount ? "1" : "0");
      if (contactsView) params.set("contacts", "1");
      const apiSort = SORT_FIELD_TO_API[sortField];
      if (apiSort !== "created_at") params.set("sort", apiSort);
      if (sortDirection === "asc") params.set("order", "asc");
      if (statusFilter !== "all") params.set("status", statusFilter);
      if (debouncedSearch) params.set("search", debouncedSearch);
      if (activeListSlug) params.set("list", activeListSlug);
      else if (activeFunnelKey) params.set("funnel", activeFunnelKey);
      // Advanced filters ON: send the encoded tree and stop setting the 8 legacy
      // filter params (form/assignees/collaborators/source/tag/created/industry —
      // status/search/list/funnel above are scope/primary, not toolbar filters,
      // and stay either way). Advanced filters OFF: byte-identical to before.
      if (advancedFiltersEnabled) {
        if (!isEmptyTree(advancedFilters.tree)) params.set("f", encodeFilterTree(advancedFilters.tree));
      } else {
        if (formFilter !== "all") params.set("form", formFilter);
        if (counselorFilter.length > 0) params.set("assignees", counselorFilter.join(","));
        if (collaboratorFilter.length > 0) params.set("collaborators", collaboratorFilter.join(","));
        if (sourceFilter.length > 0) params.set("source", sourceFilter.join(","));
        if (tagFilter !== "all") params.set("tag", tagFilter);
        if (createdFilter !== "all") params.set("created", createdFilter);
        if (prospectIndustryFilter !== "all") params.set("industry", prospectIndustryFilter);
      }
      return params;
    },
    [
      sortField, sortDirection, statusFilter, debouncedSearch, activeListSlug, activeFunnelKey,
      advancedFiltersEnabled, advancedFilters.tree,
      formFilter, counselorFilter, collaboratorFilter, sourceFilter, tagFilter, createdFilter,
      prospectIndustryFilter, contactsView,
    ],
  );

  // Everything that should reset to page 1 and force a fresh exact count (§3) when it
  // changes. itemsPerPage is included — a page-size change reshapes every page boundary.
  // Advanced-filter changes must also refetch — fetchSignature includes the encoded
  // tree (not the tree object itself, which is a fresh reference every render).
  const fetchSignature = JSON.stringify([
    activeListSlug, activeFunnelKey, statusFilter, debouncedSearch, sortField, sortDirection, itemsPerPage,
    advancedFiltersEnabled ? advancedFilters.encoded : null,
    advancedFiltersEnabled ? null : formFilter,
    advancedFiltersEnabled ? null : counselorFilter,
    advancedFiltersEnabled ? null : collaboratorFilter,
    advancedFiltersEnabled ? null : sourceFilter,
    advancedFiltersEnabled ? null : tagFilter,
    advancedFiltersEnabled ? null : createdFilter,
    advancedFiltersEnabled ? null : prospectIndustryFilter,
  ]);

  // ── Board | List (EDGEX-216) ─────────────────────────────────────────────────
  // The toggle exists only where the page handed us a board (v2 toolbar, a list/funnel with a pipeline). The
  // header, tabs, search, sort and filter chips stay mounted; only the body below swaps. The list's own fetch effect
  // keeps running in board view, so the header count is always the list's total for the current filters.
  const boardAvailable = useToolbarV2 && !!boardConfig;
  const [viewState, setViewState] = useState<ViewMode>(initialView);
  // A navigation (a tab click) brings a new `initialView` from the URL — follow it.
  useEffect(() => setViewState(initialView), [initialView]);
  const view: ViewMode = boardAvailable ? viewState : "list";
  const changeView = useCallback((next: ViewMode) => {
    setViewState(next);
    // No router round-trip: replaceState keeps every other param (list, f, q, sort...) and Next syncs it.
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.search = writeView(url.searchParams, next, "list").toString();
      window.history.replaceState(window.history.state, "", url.toString());
    }
  }, []);
  const [manageStatusesOpen, setManageStatusesOpen] = useState(false);
  // The page's own query for a column: everything the list fetch sends except paging and the scope params the
  // column replaces with its own identity (list/status for a list board, list for a funnel board).
  const boardParams = useMemo(() => {
    const p = buildFetchParams(1, 20, false);
    for (const k of ["page", "pageSize", "count", "status", "list", "funnel"]) p.delete(k);
    return p;
  }, [buildFetchParams]);

  useEffect(() => {
    if (!serverPaginated) return; // legacy consumers (Contacts, leads-organise) never fetch here

    if (isFirstFetchRef.current) {
      isFirstFetchRef.current = false;
      prevSignatureRef.current = fetchSignature;
      // Page 1 is already SSR-seeded via the `leads`/`initialTotal` props — skip the
      // redundant fetch on mount. EXCEPT when an advanced filter is already active
      // on mount (e.g. a shared `?f=` link opened fresh): page.tsx's SSR query
      // doesn't parse `f` (Phase 2b territory), so its seed is the unfiltered first
      // page — fall through to fetch the real filtered result (and its real count)
      // instead of trusting the SSR seed.
      if (!advancedFilterActive) return;
      needsCountRef.current = true;
    }

    const signatureChanged = fetchSignature !== prevSignatureRef.current;
    if (signatureChanged) {
      prevSignatureRef.current = fetchSignature;
      needsCountRef.current = true;
      if (currentPage !== 1) {
        setCurrentPage(1); // re-triggers this effect at page 1 with needsCountRef still true
        return;
      }
    }

    fetchAbortRef.current?.abort();
    const controller = new AbortController();
    fetchAbortRef.current = controller;

    const wantCount = needsCountRef.current;
    const params = buildFetchParams(currentPage, itemsPerPage, wantCount);
    setTableLoading(true);
    fetch(`/api/v1/leads?${params.toString()}`, { signal: controller.signal })
      .then((res) => res.json())
      .then((body: { data?: Lead[]; meta?: { total: number }; error?: { message?: string } }) => {
        if (controller.signal.aborted) return;
        if (!body.data) throw new Error(body.error?.message || "Couldn't load leads. Try again.");
        if (wantCount && body.meta) {
          setTotal(body.meta.total);
          needsCountRef.current = false;
          // EDGEX-146: a bulk action can empty the page we're on (delete/archive/move) — step back to
          // the last non-empty page (total 0 -> page 1) instead of showing a blank "Page 3".
          const lastPage = Math.max(1, Math.ceil(body.meta.total / itemsPerPage));
          if (currentPage > lastPage) {
            setCurrentPage(lastPage); // re-triggers this effect; the refetch loads that page
            return;
          }
        }
        setLocalLeads(body.data);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        toast.error(err instanceof Error ? err.message : "Couldn't load leads. Try again.");
      })
      .finally(() => {
        if (!controller.signal.aborted) setTableLoading(false);
      });

    return () => controller.abort();
  }, [serverPaginated, fetchSignature, currentPage, itemsPerPage, buildFetchParams, advancedFilterActive, reloadNonce]);

  // EDGEX-146: SSR prop -> client sync. The `leads`/`initialTotal` props are ALWAYS the default first
  // page (page.tsx), so they may only overwrite the client view when they describe what the user is
  // looking at: on mount / a real scope navigation (list or funnel switch), or when the client view IS
  // the SSR default (no search, status "all", default sort, page 1, default page size, no filters).
  // Otherwise a router.refresh() after a bulk action would clobber search/sort/page/status with page 1.
  // Still skipped while an advanced filter is active (page.tsx doesn't parse `?f=`; the client fetch is
  // the sole source of truth then). Legacy (non-serverPaginated) consumers keep the old always-sync.
  const syncViewRef = useRef({ serverPaginated, advancedFilterActive, scopeKey: "", isDefaultView: true });
  syncViewRef.current = {
    serverPaginated,
    advancedFilterActive,
    scopeKey: `${activeListSlug ?? ""}|${activeFunnelKey ?? ""}`,
    isDefaultView:
      !debouncedSearch &&
      statusFilter === "all" &&
      sortField === ((Object.keys(SORT_FIELD_TO_API) as SortField[]).find((f) => SORT_FIELD_TO_API[f] === LEADS_V2_DEFAULT_SORT.key) ?? "activity") &&
      sortDirection === LEADS_V2_DEFAULT_SORT.direction &&
      currentPage === 1 &&
      itemsPerPage === initialPageSize &&
      formFilter === "all" && counselorFilter.length === 0 && collaboratorFilter.length === 0 &&
      sourceFilter.length === 0 && tagFilter === "all" && createdFilter === "all" && prospectIndustryFilter === "all",
  };
  const prevScopeKeyRef = useRef<string | null>(null);
  useEffect(() => {
    const v = syncViewRef.current;
    const scopeChanged = prevScopeKeyRef.current !== v.scopeKey;
    prevScopeKeyRef.current = v.scopeKey;
    if (v.advancedFilterActive) return;
    if (v.serverPaginated && !scopeChanged && !v.isDefaultView) return;
    setLocalLeads(leads);
    setTotal(initialTotal ?? leads.length);
  }, [leads, initialTotal]);

  const { counts } = useBadgeCounts();
  const unreadLeadIds = useMemo(() => new Set(counts.unread_lead_ids), [counts.unread_lead_ids]);

  const isAdmin = role === "admin" || role === "owner";
  // Position is the source of truth: gate on resolved canEditLeads, not the legacy role string
  // (a Branch Manager has role="viewer" but canEditLeads=true). Fall back to role if not passed.
  const canCreateLead = !disableAddLead && (isAdmin || isTeamScoped);
  // EDGEX-332: owners and admins, education only.
  const canImport = (contactsView || !disableAddLead) && isAdmin && getFeatureAccess(industryId ?? null, FEATURES.LEAD_IMPORT);
  const importHref = contactsView ? "/contacts/import" : "/leads/import";
  const importLabel = contactsView ? "Import contacts" : "Import leads";
  // Same position-first gate for inline row edits (stage change, list move).
  const canEditRows = canEditLeads ?? role !== "viewer";
  const showItAgencyFields = industryId === "it_agency";
  const showBranches = maxBranches > 1;
  const eduStageGated = industryId === "education_consultancy" && !!activeListSlug && !!STAGE_FRONTLINE[activeListSlug];
  const allowedAssigneePositions = eduStageGated
    ? allowedAssigneePositionsForStage(activeListSlug, role, currentUserPositionSlug)
    : null;

  const formEntries = useMemo(() => Object.entries(formMap), [formMap]);
  const hasMultipleForms = formEntries.length > 1;

  // Get unique sources from leads (staging: split on " | "; /leads: exact string).
  // Legacy (non-serverPaginated) fallback ONLY — Contacts/leads-organise still load
  // their full matching set client-side (a separate, already-tracked cap issue), so
  // computing the facet from `localLeads` there is still an honest full-set answer.
  const clientSources = useMemo(() => {
    const s = new Set<string>();
    localLeads.forEach((l) => {
      if (!l.intake_source) return;
      if (isStagingView) {
        l.intake_source.split(" | ").forEach((part) => { const t = part.trim(); if (t) s.add(t); });
      } else {
        s.add(l.intake_source);
      }
    });
    return Array.from(s).sort();
  }, [localLeads, isStagingView]);

  // Per-source counts — cross-filtered: reflects all active filters except source itself
  const clientSourceCounts = useMemo(() => {
    const m = new Map<string, number>();
    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    localLeads.forEach((l) => {
      if (!l.intake_source) return;
      const matchesCounselor =
        counselorFilter.length === 0 ||
        (counselorFilter.includes("unassigned") && !l.assigned_to) ||
        (!!l.assigned_to && counselorFilter.includes(l.assigned_to));
      const matchesTag = tagFilter === "all" || (!!l.tags && l.tags.includes(tagFilter));
      const matchesStatus = statusFilter === "all" || l.status === statusFilter;
      const matchesForm = formFilter === "all" || l.form_config_id === formFilter;
      let matchesTime = true;
      if (createdFilter !== "all") {
        const createdAt = new Date(l.created_at).getTime();
        switch (createdFilter) {
          case "today": matchesTime = now - createdAt < dayMs; break;
          case "week": matchesTime = now - createdAt < 7 * dayMs; break;
          case "month": matchesTime = now - createdAt < 30 * dayMs; break;
        }
      }
      if (!matchesCounselor || !matchesTag || !matchesStatus || !matchesForm || !matchesTime) return;
      if (isStagingView) {
        l.intake_source.split(" | ").forEach((p) => {
          const t = p.trim();
          if (t) m.set(t, (m.get(t) ?? 0) + 1);
        });
      } else {
        m.set(l.intake_source, (m.get(l.intake_source) ?? 0) + 1);
      }
    });
    return m;
  }, [localLeads, isStagingView, counselorFilter, tagFilter, statusFilter, formFilter, createdFilter]);

  // Server-computed Source + Assigned-To facets (serverPaginated only) — replaces the
  // localLeads-only (current 25-row page) computation above/below, which is what made
  // the option lists and their counts wrong once #332 shipped narrow server pages (see
  // docs/DASHBOARD-AGGREGATES-BRIEF.md addendum + ADVANCED-FILTERS-BRIEF Phase 3
  // addendum §B/§C for the Assigned-To half). Reuses buildFetchParams' exact same
  // filter params minus pagination/sort, so this reflects every OTHER active filter —
  // matching current cross-filter behavior — via ONE extra opt-in round-trip that asks
  // for both dimensions at once (?facets=source,assignee) rather than two.
  // Same gate advancedVisibleFieldKeys uses to hide the assignees/collaborators axes
  // entirely for non-admin/non-team-scoped users — no point fetching either facet
  // for someone who can't see the dropdown.
  const wantsAssigneeFacet = isAdmin || isTeamScoped;
  const wantsCollaboratorFacet = isAdmin || isTeamScoped;
  // Destinations only exists as a field for education_consultancy (registry/leads.ts
  // Gap 4) — no point requesting a fourth dimension every other tenant can't pick.
  const wantsDestinationFacet = industryId === "education_consultancy";
  // EDGEX-204: the four profile Source fields are filterable with counts for education. Category counts ride the existing
  // `source` facet; channel / page-account / campaign are counted by the server with the list's own query.
  const wantsSourceFourFacets = industryId === "education_consultancy";
  const { lists: sourceOptionLists } = useLeadSourceOptions(wantsSourceFourFacets);
  const sourceLabels = useMemo(() => sourceLabelMaps(sourceOptionLists), [sourceOptionLists]);
  // Field of study / Level of study: unlike Destinations (a live facet over real
  // lead data), these two are FIXED dropdowns sourced from the tenant's own
  // Settings > Courses / Interested Degree Level catalogs (Admizz's explicit ask —
  // "fixed" options, not whatever happens to already be on a lead). useEduTaxonomy()
  // already fetches exactly those two catalogs (with a hardcoded fallback if the
  // tenant hasn't configured any yet) — `enabled` gates the fetch to education_
  // consultancy only, same reasoning as wantsDestinationFacet above.
  const {
    fieldsOfStudy: eduFieldsOfStudy,
    studyLevels: eduStudyLevels,
    intakeMonths: eduIntakeMonths,
    intakeYears: eduIntakeYears,
  } = useEduTaxonomy({
    enabled: wantsDestinationFacet,
  });
  const [serverSourceFacet, setServerSourceFacet] = useState<FacetOptionLike[] | null>(null);
  const [serverAssigneeFacet, setServerAssigneeFacet] = useState<FacetOptionLike[] | null>(null);
  const [serverCollaboratorFacet, setServerCollaboratorFacet] = useState<FacetOptionLike[] | null>(null);
  const [serverDestinationFacet, setServerDestinationFacet] = useState<FacetOptionLike[] | null>(null);
  const [serverChannelFacet, setServerChannelFacet] = useState<FacetOptionLike[] | null>(null);
  const [serverAccountFacet, setServerAccountFacet] = useState<FacetOptionLike[] | null>(null);
  const [serverCampaignFacet, setServerCampaignFacet] = useState<FacetOptionLike[] | null>(null);
  // EDGEX-126 footer: { stages, needFollowUp } over ALL filtered leads, from the SAME facets request (no extra HTTP call).
  const [serverSummary, setServerSummary] = useState<{ stages: number | null; needFollowUp: number | null } | null>(null);
  const facetFetchParams = useMemo(() => {
    if (!serverPaginated || isStagingView) return null; // staging view isn't serverPaginated today
    const params = buildFetchParams(1, itemsPerPage, false);
    params.delete("source");
    params.delete("page");
    params.delete("pageSize");
    params.delete("sort");
    params.delete("order");
    params.delete("count");
    // A single "source" stays the pre-existing single-dimension request (and response
    // shape) byte-for-byte — see route.ts's legacySingleSourceFacet branch.
    const dims = [
      "source",
      wantsAssigneeFacet && "assignee",
      wantsCollaboratorFacet && "collaborator",
      wantsDestinationFacet && "destination",
      wantsSourceFourFacets && "channel",
      wantsSourceFourFacets && "account",
      wantsSourceFourFacets && "campaign",
      useToolbarV2 && "summary",
    ].filter(Boolean);
    params.set("facets", dims.join(","));
    return params;
  }, [serverPaginated, isStagingView, buildFetchParams, itemsPerPage, wantsAssigneeFacet, wantsCollaboratorFacet, wantsDestinationFacet, wantsSourceFourFacets, useToolbarV2]);

  const serverFacetsActive = !!facetFetchParams;
  // Option NAMES survive a facet the server can't count (null): Source/Destination values
  // are free text that only the server can enumerate, so keep the last enumerated list and
  // just drop the numbers — an empty picker would be worse than an uncounted one.
  const [lastSourceNames, setLastSourceNames] = useState<string[]>([]);
  const [lastDestinationNames, setLastDestinationNames] = useState<string[]>([]);
  const [lastChannelNames, setLastChannelNames] = useState<string[]>([]);
  const [lastAccountNames, setLastAccountNames] = useState<string[]>([]);
  const [lastCampaignNames, setLastCampaignNames] = useState<string[]>([]);

  useEffect(() => {
    if (!facetFetchParams) {
      setServerSourceFacet(null);
      setServerAssigneeFacet(null);
      setServerCollaboratorFacet(null);
      setServerDestinationFacet(null);
      setServerChannelFacet(null);
      setServerAccountFacet(null);
      setServerCampaignFacet(null);
      setServerSummary(null);
      return;
    }
    const controller = new AbortController();
    fetch(`/api/v1/leads?${facetFetchParams.toString()}`, { signal: controller.signal })
      .then((res) => res.json())
      .then((body: {
        data?: {
          // Legacy single-dimension shape (facets=source alone).
          facet?: string;
          options?: FacetOptionLike[];
          // New multi-dimension shape (facets=source,assignee,collaborator,destination or a subset).
          facets?: {
            source?: { options: FacetOptionLike[] } | null;
            assignee?: { options: FacetOptionLike[] } | null;
            collaborator?: { options: FacetOptionLike[] } | null;
            destination?: { options: FacetOptionLike[] } | null;
            channel?: { options: FacetOptionLike[] } | null;
            account?: { options: FacetOptionLike[] } | null;
            campaign?: { options: FacetOptionLike[] } | null;
            summary?: { stages: number | null; needFollowUp: number | null } | null;
          } | null;
        };
      }) => {
        if (controller.signal.aborted) return;
        if (body.data?.facet === "source") {
          // `counts: null` (Stage filter / un-translatable tree) = no faithful number: keep
          // null so the picker lists options uncounted rather than blanking on `[]`.
          setServerSourceFacet((body.data as { counts?: null }).counts === null ? null : (body.data.options ?? []));
          setServerAssigneeFacet(null);
          setServerCollaboratorFacet(null);
          setServerDestinationFacet(null);
          setServerChannelFacet(null);
          setServerAccountFacet(null);
          setServerCampaignFacet(null);
          setServerSummary(null);
        } else if (body.data?.facets === null || body.data?.facets === undefined) {
          // route.ts returns `facets: null` when the active ?f= tree isn't losslessly
          // expressible into lead_aggregates() (treeToAggregateParams §E — e.g. any
          // `contains`/`starts_with` text filter, a field outside its narrow param
          // list, or the top-level AND/OR toggle set to OR). That is NOT "zero people
          // match" — it's "no server number for this tree at all." Setting the facet
          // states to `[]` here (as if the server had answered) would make sources/
          // counselorCounts/collaboratorCounts below treat an EMPTY-BUT-TRUTHY array as
          // authoritative and permanently blank the Source/Assigned-To/Collaborators
          // pickers for as long as that condition stays in the tree — you couldn't even
          // add a new filter on those axes. `null` is the one value those memos already
          // treat as "no server answer, use the client-computed (page-scoped) fallback"
          // — the same path they take before the very first fetch resolves.
          setServerSourceFacet(null);
          setServerAssigneeFacet(null);
          setServerCollaboratorFacet(null);
          setServerDestinationFacet(null);
          setServerChannelFacet(null);
          setServerAccountFacet(null);
          setServerCampaignFacet(null);
          setServerSummary(null);
        } else {
          // Per-facet `null` from the server means "no faithful number for this facet
          // under the active filters" (e.g. a Stage filter on Source/Destination, or a
          // top-level OR tree) — kept as null so the pickers list the options WITHOUT a
          // count (see the *Counts memos below) instead of an empty-but-truthy array
          // (which would blank the picker) or a page-scoped guess (which would be wrong).
          const f = body.data.facets;
          const pick = (v: { options: FacetOptionLike[] } | null | undefined, wanted: boolean) =>
            !wanted || v === null ? null : (v?.options ?? []);
          if (f.source) setLastSourceNames(f.source.options.map((o) => o.name));
          if (f.destination) setLastDestinationNames(f.destination.options.map((o) => o.name));
          if (f.channel) setLastChannelNames(f.channel.options.map((o) => o.name));
          if (f.account) setLastAccountNames(f.account.options.map((o) => o.name));
          if (f.campaign) setLastCampaignNames(f.campaign.options.map((o) => o.name));
          setServerSourceFacet(pick(f.source, true));
          setServerAssigneeFacet(pick(f.assignee, wantsAssigneeFacet));
          setServerCollaboratorFacet(pick(f.collaborator, wantsCollaboratorFacet));
          setServerDestinationFacet(pick(f.destination, wantsDestinationFacet));
          setServerChannelFacet(pick(f.channel, wantsSourceFourFacets));
          setServerAccountFacet(pick(f.account, wantsSourceFourFacets));
          setServerCampaignFacet(pick(f.campaign, wantsSourceFourFacets));
          setServerSummary(f.summary ?? null);
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        // Keep the previous facet (if any) rather than blanking the dropdown on a
        // transient failure — the leads page itself already surfaced the error.
        console.error("Failed to load lead facets", err);
      });
    return () => controller.abort();
  }, [facetFetchParams, wantsAssigneeFacet, wantsCollaboratorFacet, wantsDestinationFacet, wantsSourceFourFacets]);

  const sources = useMemo(
    () =>
      serverSourceFacet
        ? serverSourceFacet.map((o) => o.name)
        : serverFacetsActive && lastSourceNames.length > 0
          ? lastSourceNames
          : clientSources,
    [serverSourceFacet, clientSources, serverFacetsActive, lastSourceNames],
  );
  // FACET-COUNT-CONSISTENCY: on a server-faceted surface (`facetFetchParams` set) a count is
  // shown ONLY if the server answered it. `null` = "no number" (still loading, or the
  // server said it can't count faithfully) — labels drop the "(n)" and >0 gates are skipped.
  // The old fallback to counting the loaded 25-row page is gone there: it produced numbers
  // that disagreed with the rows. Surfaces with no server facets keep their client counts.
  const sourceCounts = useMemo<Map<string, number> | null>(() => {
    if (serverSourceFacet) return new Map(serverSourceFacet.map((o) => [o.name, o.count]));
    return serverFacetsActive ? null : clientSourceCounts;
  }, [serverSourceFacet, clientSourceCounts, serverFacetsActive]);

  // Per-counselor counts — cross-filtered: reflects all active filters except counselor
  // itself. Client-side fallback for surfaces that aren't serverPaginated (Contacts,
  // leads-organise — see the comment on the block above) and computed from `localLeads`
  // only, so it is page-scoped exactly like the old `counselorCounts` used to be —
  // that's the bug §B of the Phase 3 addendum fixes for the serverPaginated table.
  const clientCounselorCounts = useMemo(() => {
    const m = new Map<string, number>();
    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    localLeads.forEach((l) => {
      const matchesSource =
        sourceFilter.length === 0 ||
        (l.intake_source?.split(" | ").map((p) => p.trim()).some((p) => sourceFilter.includes(p)) ?? false);
      const matchesTag = tagFilter === "all" || (!!l.tags && l.tags.includes(tagFilter));
      const matchesStatus = statusFilter === "all" || l.status === statusFilter;
      const matchesForm = formFilter === "all" || l.form_config_id === formFilter;
      let matchesTime = true;
      if (createdFilter !== "all") {
        const createdAt = new Date(l.created_at).getTime();
        switch (createdFilter) {
          case "today": matchesTime = now - createdAt < dayMs; break;
          case "week": matchesTime = now - createdAt < 7 * dayMs; break;
          case "month": matchesTime = now - createdAt < 30 * dayMs; break;
        }
      }
      if (!matchesSource || !matchesTag || !matchesStatus || !matchesForm || !matchesTime) return;
      const key = l.assigned_to ?? "unassigned";
      m.set(key, (m.get(key) ?? 0) + 1);
    });
    return m;
  }, [localLeads, sourceFilter, tagFilter, statusFilter, formFilter, createdFilter]);

  // Server-computed Assigned-To facet takes priority when available (serverPaginated +
  // isAdmin/isTeamScoped) — exact, tenant-wide counts via lead_aggregates()'s `counselor`
  // dimension (ADVANCED-FILTERS-BRIEF Phase 3 addendum §C), not the 25-row page above.
  const counselorCounts = useMemo<Map<string, number> | null>(() => {
    if (serverAssigneeFacet) return new Map(serverAssigneeFacet.map((o) => [o.name, o.count]));
    return serverFacetsActive && wantsAssigneeFacet ? null : clientCounselorCounts;
  }, [serverAssigneeFacet, clientCounselorCounts, serverFacetsActive, wantsAssigneeFacet]);

  // Get unique counselors (assigned_to users)
  const counselors = useMemo(() => {
    const c = new Map<string, string>();
    Object.entries(memberMap).forEach(([userId, email]) => {
      c.set(userId, email);
    });
    return Array.from(c.entries());
  }, [memberMap]);

  // Per-collaborator counts — cross-filtered: reflects all active filters except collaborator
  // itself. Client-side fallback for surfaces that aren't serverPaginated, computed from
  // `localLeads` only (the current 25-row server page) — same page-scoping caveat
  // clientCounselorCounts above carries, and the one migration 207 / getCollaboratorFacet
  // closes for the serverPaginated table (see collaboratorCounts below).
  const clientCollaboratorCounts = useMemo(() => {
    const m = new Map<string, number>();
    const now = Date.now();
    const dayMs = 24 * 60 * 60 * 1000;
    localLeads.forEach((l) => {
      const matchesSource =
        sourceFilter.length === 0 ||
        (isStagingView
          ? (l.intake_source?.split(" | ").map((p) => p.trim()).some((p) => sourceFilter.includes(p)) ?? false)
          : (l.intake_source ? sourceFilter.includes(l.intake_source) : false));
      const matchesCounselor =
        counselorFilter.length === 0 ||
        (counselorFilter.includes("unassigned") && !l.assigned_to) ||
        (!!l.assigned_to && counselorFilter.includes(l.assigned_to));
      const matchesTag = tagFilter === "all" || (!!l.tags && l.tags.includes(tagFilter));
      const matchesStatus = statusFilter === "all" || l.status === statusFilter;
      const matchesForm = formFilter === "all" || l.form_config_id === formFilter;
      let matchesTime = true;
      if (createdFilter !== "all") {
        const createdAt = new Date(l.created_at).getTime();
        switch (createdFilter) {
          case "today": matchesTime = now - createdAt < dayMs; break;
          case "week": matchesTime = now - createdAt < 7 * dayMs; break;
          case "month": matchesTime = now - createdAt < 30 * dayMs; break;
        }
      }
      if (!matchesSource || !matchesCounselor || !matchesTag || !matchesStatus || !matchesForm || !matchesTime) return;
      (leadCollaborators[l.id] ?? []).forEach((userId) => {
        m.set(userId, (m.get(userId) ?? 0) + 1);
      });
    });
    return m;
  }, [localLeads, leadCollaborators, sourceFilter, counselorFilter, tagFilter, statusFilter, formFilter, createdFilter, isStagingView]);

  // Server-computed Collaborators facet (serverPaginated only, migration 207) — exact,
  // tenant-wide counts via lead_aggregates()'s new `collaborator` dimension, replacing
  // the 25-row-page-scoped clientCollaboratorCounts above for the surface that matters
  // (the /leads Collaborators picker in both the Advanced Filter bar and the legacy
  // toolbar dropdown). Mirrors counselorCounts' server-preferred-with-client-fallback shape.
  const collaboratorCounts = useMemo<Map<string, number> | null>(() => {
    if (serverCollaboratorFacet) return new Map(serverCollaboratorFacet.map((o) => [o.name, o.count]));
    return serverFacetsActive && wantsCollaboratorFacet ? null : clientCollaboratorCounts;
  }, [serverCollaboratorFacet, clientCollaboratorCounts, serverFacetsActive, wantsCollaboratorFacet]);

  // Per-destination counts — client-side fallback for non-serverPaginated surfaces
  // (and the brief moment before the first facet fetch resolves), computed straight
  // off `l.destinations` (no separate map to join, unlike collaborators). Page-scoped
  // like every client-side fallback above — migration 208's `destination` dimension
  // (see destinationCounts below) is what actually matters for the /leads picker.
  const clientDestinationCounts = useMemo(() => {
    const m = new Map<string, number>();
    localLeads.forEach((l) => {
      (l.destinations ?? []).forEach((dest) => {
        if (!dest) return;
        m.set(dest, (m.get(dest) ?? 0) + 1);
      });
    });
    return m;
  }, [localLeads]);

  // Server-computed Destinations facet (serverPaginated + education_consultancy only,
  // migration 208) — closes the gap where "Destinations" had NO option source at all
  // (registry/leads.ts Gap 3): nothing previously fed this field's picker any values.
  const destinationCounts = useMemo<Map<string, number> | null>(() => {
    if (serverDestinationFacet) return new Map(serverDestinationFacet.map((o) => [o.name, o.count]));
    return serverFacetsActive && wantsDestinationFacet ? null : clientDestinationCounts;
  }, [serverDestinationFacet, clientDestinationCounts, serverFacetsActive, wantsDestinationFacet]);

  // EDGEX-204: counts for Source channel / page-account / campaign — server-counted with the list's own query, or no
  // number at all (null): never a guess from the loaded page.
  const channelCounts = useMemo<Map<string, number> | null>(() => (serverChannelFacet ? new Map(serverChannelFacet.map((o) => [o.name, o.count])) : null), [serverChannelFacet]);
  const accountCounts = useMemo<Map<string, number> | null>(() => (serverAccountFacet ? new Map(serverAccountFacet.map((o) => [o.name, o.count])) : null), [serverAccountFacet]);
  const campaignCounts = useMemo<Map<string, number> | null>(() => (serverCampaignFacet ? new Map(serverCampaignFacet.map((o) => [o.name, o.count])) : null), [serverCampaignFacet]);

  // Secondary toolbar filters (form/counselor/collaborator/source/tag/created/
  // prospect industry). serverPaginated mode sends these as query params (buildFetchParams
  // above) and the API applies them — localLeads already IS a fully server-filtered page,
  // so this predicate is NOT re-applied there (see `filtered` below). It's still needed
  // for the two legacy (non-serverPaginated) consumers — Contacts, leads-organise — which
  // keep their pre-PR "load everything, filter client-side" behavior unchanged.
  const matchesSecondaryFilters = useCallback((lead: Lead): boolean => {
    const matchesForm =
      formFilter === "all" || lead.form_config_id === formFilter;
    const matchesCounselor =
      counselorFilter.length === 0 ||
      (counselorFilter.includes("unassigned") && !lead.assigned_to) ||
      (!!lead.assigned_to && counselorFilter.includes(lead.assigned_to));
    const matchesSource =
      sourceFilter.length === 0 ||
      (isStagingView
        ? (lead.intake_source?.split(" | ").map((p) => p.trim()).some((p) => sourceFilter.includes(p)) ?? false)
        : (lead.intake_source ? sourceFilter.includes(lead.intake_source) : false));

    const matchesCollaborator = matchesCollaboratorFilter(lead.id, collaboratorFilter, leadCollaborators);

    const matchesTag =
      tagFilter === "all" || (lead.tags && lead.tags.includes(tagFilter));

    const matchesProspectIndustry =
      prospectIndustryFilter === "all" ||
      (prospectIndustryFilter === "__none__"
        ? !lead.prospect_industry
        : lead.prospect_industry === prospectIndustryFilter);

    // Created date filter
    let matchesCreated = true;
    if (createdFilter !== "all") {
      const createdAt = new Date(lead.created_at).getTime();
      const now = Date.now();
      const dayMs = 24 * 60 * 60 * 1000;
      switch (createdFilter) {
        case "today":
          matchesCreated = now - createdAt < dayMs;
          break;
        case "week":
          matchesCreated = now - createdAt < 7 * dayMs;
          break;
        case "month":
          matchesCreated = now - createdAt < 30 * dayMs;
          break;
      }
    }

    return matchesForm && matchesCounselor && matchesSource && matchesCollaborator && matchesTag && matchesCreated && matchesProspectIndustry;
  }, [formFilter, counselorFilter, sourceFilter, collaboratorFilter, leadCollaborators, isStagingView, tagFilter, createdFilter, prospectIndustryFilter]);

  // serverPaginated: localLeads is already one page, fully filtered/sorted server-side
  // (status, search, sort, AND all seven secondary toolbar filters) — nothing left to
  // apply here. Legacy mode (Contacts, leads-organise): unchanged pre-PR behavior —
  // status/search/sort/secondary filters are all still client-side over the FULL `leads`
  // prop (not localLeads), preserving exact prior semantics for those two consumers.
  const filtered = useMemo(() => {
    if (serverPaginated) return localLeads;

    let result = leads.filter((lead) => {
      const matchesStatus = statusFilter === "all" || lead.status === statusFilter;
      const searchLower = search.toLowerCase();
      const assignedEmail = lead.assigned_to ? memberMap[lead.assigned_to] || "" : "";
      const matchesSearch =
        !search ||
        lead.first_name?.toLowerCase().includes(searchLower) ||
        lead.last_name?.toLowerCase().includes(searchLower) ||
        lead.email?.toLowerCase().includes(searchLower) ||
        lead.phone?.toLowerCase().includes(searchLower) ||
        lead.city?.toLowerCase().includes(searchLower) ||
        lead.display_id?.toLowerCase().includes(searchLower) ||
        assignedEmail.toLowerCase().includes(searchLower);
      return matchesStatus && matchesSearch && matchesSecondaryFilters(lead);
    });

    result = [...result].sort((a, b) => {
      let comparison = 0;
      switch (sortField) {
        case "activity":
          comparison = new Date(a.last_activity_at).getTime() - new Date(b.last_activity_at).getTime();
          break;
        case "updated":
          comparison = new Date(a.updated_at).getTime() - new Date(b.updated_at).getTime();
          break;
        case "created":
          comparison = new Date(a.created_at).getTime() - new Date(b.created_at).getTime();
          break;
        case "name": {
          const nameA = getLeadFullName(a, "").toLowerCase();
          const nameB = getLeadFullName(b, "").toLowerCase();
          comparison = nameA.localeCompare(nameB);
          break;
        }
        case "email": {
          const emailA = (a.email || "").toLowerCase();
          const emailB = (b.email || "").toLowerCase();
          comparison = emailA.localeCompare(emailB);
          break;
        }
        // Local mirror of the field registry's last_touched_at/NULLS FIRST rule
        // (src/lib/filters/registry/leads.ts's follow_up_needed FieldDef) for the
        // two legacy (non-serverPaginated) consumers — Contacts, leads-organise —
        // that never hit GET /api/v1/leads's ?sort= and sort client-side instead.
        case "follow_up_needed": {
          const aVal = a.last_touched_at ? new Date(a.last_touched_at).getTime() : null;
          const bVal = b.last_touched_at ? new Date(b.last_touched_at).getTime() : null;
          if (aVal === null && bVal === null) comparison = 0;
          else if (aVal === null) comparison = -1;
          else if (bVal === null) comparison = 1;
          else comparison = aVal - bVal;
          break;
        }
        default:
          comparison = 0;
      }
      return sortDirection === "asc" ? comparison : -comparison;
    });

    return result;
  }, [serverPaginated, localLeads, leads, matchesSecondaryFilters, statusFilter, search, memberMap, sortField, sortDirection]);

  // Legacy mode has no server total — `filtered.length` (post status/search, pre-slice)
  // already is that world's ground truth for "N leads match".
  const effectiveTotal = serverPaginated ? total : filtered.length;

  const clearFilters = () => {
    setSearch("");
    setStatusFilter("all");
    setFormFilter("all");
    setCounselorFilter([]);
    setSourceFilter([]);
    setCollaboratorFilter([]);
    setTagFilter("all");
    setCreatedFilter("all");
    setProspectIndustryFilter("all");
    setCurrentPage(1);
  };

  const activeFiltersCount = [
    search !== "",
    statusFilter !== "all",
    formFilter !== "all",
    counselorFilter.length > 0,
    sourceFilter.length > 0,
    collaboratorFilter.length > 0,
    tagFilter !== "all",
    createdFilter !== "all",
    prospectIndustryFilter !== "all",
  ].filter(Boolean).length;

  // Assignment hint for the staging Move-to-list dialog
  const selectionAssignmentHint = useMemo(() => {
    if (!routesInOneStep || selectedIds.size === 0) return null;
    const selectedLeads = localLeads.filter((l) => selectedIds.has(l.id));
    const rawAssignees = selectedLeads.map((l) => l.assigned_to ?? null);
    const distinct = new Set(rawAssignees);
    if (distinct.size === 1) {
      const single = Array.from(distinct)[0];
      if (single === null) {
        return "Selected leads are unassigned — pick a member to assign them on route.";
      }
      const name = holderLabel(single, memberNames, memberMap) || single;
      return `All selected are assigned to ${name} — 'Keep current assignee' leaves them with this owner.`;
    }
    return "Selected leads have mixed assignees — choosing a member reassigns all of them.";
  }, [routesInOneStep, selectedIds, localLeads, memberMap, memberNames]);

  // serverPaginated: `filtered` (secondary-filtered localLeads) already IS the current
  // page — no client-side slice. Legacy mode: `filtered` is the full matching set
  // (status/search/sort/secondary all applied above, unsliced) and still needs the
  // old .slice() pagination.
  const totalPages = effectiveTotal > 0 ? Math.ceil(effectiveTotal / itemsPerPage) : 1;
  const startIndex = (currentPage - 1) * itemsPerPage;
  const endIndex = Math.min(startIndex + itemsPerPage, effectiveTotal);
  const paginatedLeads = useMemo(
    () => (serverPaginated ? filtered : filtered.slice(startIndex, endIndex)),
    [serverPaginated, filtered, startIndex, endIndex],
  );

  // Callback-due leads float to the top, unconditionally, regardless of whatever
  // sort is active — a display-order transform layered on top of the already-sorted
  // page, not a sort field of its own (item 3 of the follow-up/callback-due
  // follow-ups brief). Stable partition: relative order within each group (due /
  // not-due) is preserved from `paginatedLeads`. Applies identically to the
  // server-paginated path and the two legacy client-sort consumers, since both
  // funnel through paginatedLeads before render.
  const displayLeads = useMemo(() => {
    if (industryId !== "education_consultancy") return paginatedLeads;
    const due: Lead[] = [];
    const rest: Lead[] = [];
    for (const lead of paginatedLeads) {
      (isCallbackDue(lead) ? due : rest).push(lead);
    }
    return due.length > 0 ? [...due, ...rest] : paginatedLeads;
  }, [paginatedLeads, industryId]);

  // Legacy mode only: server mode's page-1 reset lives in the fetch effect's signature
  // check above; nothing else would reset a stale page here now that filtered.length
  // can shrink out from under a selected page (e.g. narrowing a secondary filter).
  useEffect(() => {
    if (!serverPaginated && currentPage > totalPages && totalPages > 0) {
      setCurrentPage(1);
    }
  }, [serverPaginated, currentPage, totalPages]);

  const statusFilterOptions = useMemo(() => {
    const activeList = leadLists.find((l) => l.slug === activeListSlug);
    const pid = activeList?.pipeline_id ?? null;
    const listStages = pid
      ? stages.filter((s) => s.pipeline_id === pid).sort((a, b) => a.position - b.position)
      : [];
    // Lists without a pipeline (master "All Leads" view, staging lists) keep the legacy global statuses.
    if (listStages.length === 0) {
      return [
        { value: "all", label: "All Status", description: "Show all leads" },
        { value: "new", label: "New", description: "Fresh submissions" },
        { value: "partial", label: "Partial", description: "Incomplete forms" },
        { value: "contacted", label: "Contacted", description: "In communication" },
        { value: "enrolled", label: "Enrolled", description: "Successfully converted" },
        { value: "rejected", label: "Rejected", description: "Not moving forward" },
      ];
    }
    return [
      { value: "all", label: "All Status", description: "Show all leads" },
      // Real stage color, threaded through so the advanced-filter chip can
      // render the same tinted badge the status column already does
      // elsewhere — not a new color, the stage's own.
      ...listStages.map((s) => ({ value: s.slug, label: s.name, color: s.color })),
    ];
  }, [leadLists, activeListSlug, stages]);

  const selectedCount = selectedIds.size;
  const allSelected = paginatedLeads.length > 0 && paginatedLeads.every((l) => selectedIds.has(l.id));
  const someSelected = paginatedLeads.some((l) => selectedIds.has(l.id)) && !allSelected;
  // Legacy mode: `filtered` already holds every matching row (unchanged pre-PR
  // behavior), so .every() over it is exact. serverPaginated mode: "every matching
  // lead is selected" means "selectedIds reached the server total" instead (localLeads
  // no longer holds every matching row).
  const allResultsSelected = serverPaginated
    ? total > 0 && selectedIds.size >= total
    : filtered.length > 0 && filtered.every((l) => selectedIds.has(l.id));

  // serverPaginated only: resolves the FULL set of ids matching every active filter
  // (list/funnel/status/search/sort AND the seven secondary toolbar filters, all sent
  // via buildFetchParams) via paginated GET calls — never a single giant id array or
  // client-held "everything" (non-negotiable #1). Legacy mode's "select all" is the
  // plain synchronous `filtered` set (see the banner button below); it never calls
  // this. Bulk mutation calls then chunk the resulting selection into <=100-id
  // batches (existing API cap).
  async function selectAllMatching() {
    if (!serverPaginated || total <= 0) return;
    setTableLoading(true);
    try {
      const collected: string[] = [];
      const PAGE_SIZE = 100;
      const SAFETY_MAX_PAGES = 500; // 50,000 rows of headroom — well past any real tenant today
      for (let page = 1; page <= SAFETY_MAX_PAGES; page++) {
        const params = buildFetchParams(page, PAGE_SIZE, false);
        const res = await fetch(`/api/v1/leads?${params.toString()}`);
        const body = await res.json();
        if (!res.ok || !body.data) throw new Error(body.error?.message || "Couldn't select all matching leads. Try again.");
        collected.push(...(body.data as Lead[]).map((l) => l.id));
        if (body.data.length < PAGE_SIZE || collected.length >= total) break;
      }
      setSelectedIds(new Set(collected));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't select all matching leads. Try again.");
    } finally {
      setTableLoading(false);
    }
  }

  // Auto-route list based on assignee's position (fires for any view when positionSlugMap available).
  // Uses allLeadLists (all pipeline lists) so position-restricted lists are still reachable for routing.
  const assignAutoListId = useMemo(() => {
    if (!assignTo || assignTo === "unassign") return null;
    const posSlug = positionSlugMap?.[assignTo] ?? null;
    const listSlug = posSlug ? (POSITION_ROUTE_MAP[posSlug] ?? null) : null;
    const listPool = allLeadLists ?? leadLists;
    return listSlug ? (listPool.find((l) => l.slug === listSlug)?.id ?? null) : null;
  }, [assignTo, positionSlugMap, leadLists, allLeadLists]);

  // Branch-manager options are locked to their own branch (server rejects any other —
  // bulk/route.ts §4.2). Tenants without the multi-branch feature have branches=[]; the
  // Branch/Stage requirement only applies when there's actually a branch to pick.
  const assignDialogBranches = isTeamScoped && userBranchId
    ? branches.filter((b) => b.id === userBranchId)
    : branches;
  const assignBranchRequired = routesInOneStep && assignDialogBranches.length > 0;
  const assignDialogPipelineLists = leadLists.filter((l) => !l.is_staging && !l.is_archive);

  // Staging Assign dialog: once a branch + stage are picked, narrow "Assigned to" down
  // to that stage's frontline position within that branch, plus the branch manager and
  // admin/owner — mirrors the Assignee facet's allowedAssigneePositionsForStage gate.
  const assignDialogStageSlug = assignListId
    ? assignDialogPipelineLists.find((l) => l.id === assignListId)?.slug ?? null
    : null;
  const assignDialogAllowedPositions = assignDialogStageSlug
    ? allowedAssigneePositionsForStage(assignDialogStageSlug, role, currentUserPositionSlug)
    : null;
  const assignDialogBranchManagerId = assignBranchId
    ? assignDialogBranches.find((b) => b.id === assignBranchId)?.manager_user_id ?? null
    : null;
  const assignDialogMembers = useMemo(() => {
    const pool = Array.from(
      new Map((assignableMembers ?? teamMembers.filter((m) => m.canEditLeads !== false)).map((m) => [m.user_id, m])).values(),
    );
    if (!assignBranchRequired || !assignBranchId) return pool;
    return pool.filter((m) => {
      if (m.role === "owner" || m.role === "admin") return true;
      if (m.user_id === assignDialogBranchManagerId) return true;
      if (memberBranchMap[m.user_id] !== assignBranchId) return false;
      if (!assignDialogAllowedPositions) return true;
      const posSlug = positionSlugMap?.[m.user_id] ?? null;
      return !!posSlug && assignDialogAllowedPositions.has(posSlug);
    });
  }, [assignableMembers, teamMembers, assignBranchRequired, assignBranchId, assignDialogBranchManagerId, memberBranchMap, assignDialogAllowedPositions, positionSlugMap]);

  // Narrowing branch/stage can drop the previously-picked assignee out of the list — clear
  // it so a stale, no-longer-visible selection can't silently ride along on submit.
  useEffect(() => {
    if (assignBranchRequired && assignTo && !assignDialogMembers.some((m) => m.user_id === assignTo)) {
      setAssignTo("");
    }
  }, [assignBranchRequired, assignTo, assignDialogMembers]);

  function toggleSelectAll() {
    if (allSelected) {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        paginatedLeads.forEach((l) => next.delete(l.id));
        return next;
      });
    } else {
      setSelectedIds((prev) => {
        const next = new Set(prev);
        paginatedLeads.forEach((l) => next.add(l.id));
        return next;
      });
    }
  }

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  }

  // selectedIds is trusted directly (no re-filter against the loaded page) — it is
  // only ever populated by real toggles against rows that were on-screen, or by
  // selectAllMatching()'s server-paginated fetch above, both always-valid sources.
  // (The old `filteredIds`-based re-filter silently dropped any selected id not on
  // the CURRENT page, which under "select all N" bulk-deleted/assigned only the
  // visible page instead of the full selection — fixed as part of this refactor.)
  async function handleBulkDelete() {
    const idsToDelete = Array.from(selectedIds);

    if (idsToDelete.length === 0) {
      toast.error("No leads selected");
      return;
    }

    setIsDeleting(true);
    try {
      let deleted = 0;
      for (let i = 0; i < idsToDelete.length; i += CHUNK_SIZE) {
        const chunk = idsToDelete.slice(i, i + CHUNK_SIZE);
        const response = await fetch("/api/v1/leads/bulk", {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: chunk }),
        });
        const data = await response.json();
        if (!response.ok) {
          throw new Error(data.error?.message || "Couldn't delete leads. Try again.");
        }
        deleted += data.data.deleted as number;
      }

      toast.success(`Deleted ${deleted} lead${deleted !== 1 ? "s" : ""}`);
      setSelectedIds(new Set());
      setDeleteDialogOpen(false);
      router.refresh();
      reloadCurrentView(); // EDGEX-146: keep the current view
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't delete leads. Try again.");
    } finally {
      setIsDeleting(false);
    }
  }

  // `targetOverride` is the command dialog's pick (state would not be updated yet); the legacy dialog passes nothing.
  async function handleBulkAssign(targetOverride?: string): Promise<boolean> {
    const idsToAssign = assignTargetIds ?? Array.from(selectedIds);
    const target = targetOverride ?? assignTo;
    const autoListId = (() => {
      if (!target || target === "unassign") return null;
      const posSlug = positionSlugMap?.[target] ?? null;
      const listSlug = posSlug ? (POSITION_ROUTE_MAP[posSlug] ?? null) : null;
      const listPool = allLeadLists ?? leadLists;
      return listSlug ? (listPool.find((l) => l.slug === listSlug)?.id ?? null) : null;
    })();

    if (idsToAssign.length === 0) {
      toast.error("No leads selected");
      return false;
    }
    if (assignBranchRequired && (!assignBranchId || !assignListId || !target)) {
      toast.error("Please select a branch, stage, and assignee");
      return false;
    }

    setIsAssigning(true);
    try {
      let updated = 0;
      for (let i = 0; i < idsToAssign.length; i += CHUNK_SIZE) {
        const chunk = idsToAssign.slice(i, i + CHUNK_SIZE);
        const response = await fetch("/api/v1/leads/bulk", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ids: chunk,
            ...(target && { assigned_to: target === "unassign" ? null : target }),
            ...(assignBranchRequired
              ? { branch_id: assignBranchId, list_id: assignListId }
              : (autoListId ? { list_id: autoListId, list_auto: true } : {})),
          }),
        });
        const data = await response.json();
        if (!response.ok) {
          throw new Error(data.error?.message || "Couldn't assign leads. Try again.");
        }
        updated += data.data.updated as number;
      }

      const who = teamMembers.find((m) => m.user_id === target)?.name;
      toast.success(target === "unassign" ? "Unassigned" : who ? `Assigned to ${who}` : "Assigned", {
        description: `${updated.toLocaleString()} lead${updated !== 1 ? "s" : ""} ${target === "unassign" ? "unassigned" : "assigned"}`,
      });
      if (!assignTargetIds) setSelectedIds(new Set());
      setAssignTargetIds(null);
      setPreviewRefresh((n) => n + 1);
      setAssignDialogOpen(false);
      setAssignTo("");
      setAssignBranchId("");
      setAssignListId("");
      router.refresh();
      reloadCurrentView(); // EDGEX-146: keep the current view
      return true;
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't assign leads. Try again.");
      return false;
    } finally {
      setIsAssigning(false);
    }
  }

  // Tag list (with lead counts) for the Add tag dialog: loaded when it opens, from the scoped endpoint. If it fails the dialog
  // falls back to the tags on the loaded rows (no counts).
  useEffect(() => {
    if (bulkPalette !== "tag") return;
    const controller = new AbortController();
    fetch("/api/v1/leads/tags", { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : null))
      .then((b: { data?: { tags: Array<{ tag: string; count: number | null }> } } | null) => {
        if (!controller.signal.aborted) setTagOptions(b?.data?.tags ?? null);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [bulkPalette]);

  // EDGEX-127 bulk Add tag. Same chunking + selection (incl. "select all N matching") as Assign; the API unions the tags
  // into each lead and reports how many writes failed. Returns true when the picker may close.
  async function handleBulkAddTags(tags: string[]): Promise<boolean> {
    const ids = Array.from(selectedIds);
    if (ids.length === 0 || tags.length === 0) return false;
    let updated = 0;
    let failed = 0;
    let firstError = "";
    for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
      const chunk = ids.slice(i, i + CHUNK_SIZE);
      try {
        const response = await fetch("/api/v1/leads/bulk", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: chunk, add_tags: tags }),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error?.message || "Couldn't add tags. Try again.");
        updated += data.data.updated as number;
        failed += (data.data.failed as number) + ((data.data.notFound as string[] | undefined)?.length ?? 0);
      } catch (error) {
        failed += chunk.length;
        if (!firstError) firstError = error instanceof Error ? error.message : "Failed to add tags";
      }
    }
    const what = tags.length === 1 ? `“${tags[0]}”` : `${tags.length} tags`;
    if (failed === 0) {
      toast.success("Tag added", { description: `${what} added to ${updated.toLocaleString()} ${updated === 1 ? "lead" : "leads"}` });
    } else if (updated === 0) {
      toast.error("Couldn’t add tags", { description: firstError || `${failed.toLocaleString()} leads could not be tagged.` });
      return false;
    } else {
      toast.error(`Couldn’t tag ${failed.toLocaleString()} ${failed === 1 ? "lead" : "leads"}`, {
        description: `${firstError || "You can only tag leads in your scope."} The other ${updated.toLocaleString()} were tagged with ${what}.`,
      });
    }
    setSelectedIds(new Set());
    router.refresh();
    reloadCurrentView(); // EDGEX-146: keep the current view
    return true;
  }

  async function handleBulkAssignBranch() {
    const idsToAssign = Array.from(selectedIds);
    if (idsToAssign.length === 0) {
      toast.error("No leads selected");
      return;
    }
    setIsAssigningBranch(true);
    try {
      let shared = 0;
      for (let i = 0; i < idsToAssign.length; i += CHUNK_SIZE) {
        const chunk = idsToAssign.slice(i, i + CHUNK_SIZE);
        const response = await fetch("/api/v1/leads/bulk/share", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ids: chunk,
            branch_ids: [assignToBranch],
          }),
        });
        const data = await response.json();
        if (!response.ok) {
          throw new Error(data.error?.message || "Couldn't share leads. Try again.");
        }
        shared += data.data.shared as number;
      }
      const branchName = branches.find((b) => b.id === assignToBranch)?.name ?? "branch";
      toast.success(`Shared ${shared} lead${shared !== 1 ? "s" : ""} to ${branchName}`);
      setSelectedIds(new Set());
      setBranchAssignDialogOpen(false);
      setAssignToBranch("");
      router.refresh();
      reloadCurrentView(); // EDGEX-146: keep the current view
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't share leads. Try again.");
    } finally {
      setIsAssigningBranch(false);
    }
  }

  const moveTargetList = leadLists.find((l) => l.id === moveListId) ?? null;
  const moveTargetIsArchive = moveTargetList?.is_archive ?? false;
  // The "Archived" list, used by the bulk Archive shortcut (opens the move dialog pre-targeted here).
  const archivedList = leadLists.find((l) => l.slug === "archived") ?? leadLists.find((l) => l.is_archive) ?? null;
  // it_agency: "Graduate → Sales Leads" shortcut, enabled only when viewing the Fit-Qualified stage.
  const graduateTargetList = leadLists.find((l) => l.funnel_key === "sales_leads" && l.slug === "new-prospect") ?? null;
  const canGraduate = industryId === "it_agency" && activeListSlug === "fit-qualified" && !!graduateTargetList;

  // Restore from the recycle bin (Delete view → clears deleted_at, no Stage/Status
  // pick — unrelated to Archive). Archive restore is handled by the restore dialog
  // below, which requires an explicit Stage + Status before the lead leaves Archived.
  async function restoreLeads(ids: string[]) {
    if (ids.length === 0) return;
    try {
      let restored = 0;
      for (let i = 0; i < ids.length; i += CHUNK_SIZE) {
        const chunk = ids.slice(i, i + CHUNK_SIZE);
        const res = await fetch("/api/v1/leads/bulk/restore", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ids: chunk }),
        });
        if (!res.ok) throw new Error("restore failed");
        restored += chunk.length;
      }
      toast.success(`Restored ${restored} lead${restored !== 1 ? "s" : ""}`);
      setSelectedIds(new Set());
      router.refresh();
      reloadCurrentView(); // EDGEX-146: keep the current view
    } catch {
      toast.error("Couldn't restore. Try again.");
    }
  }

  const restoreTargetList = leadLists.find((l) => l.id === restoreListId) ?? null;
  const restoreStageOptions = useMemo(() => {
    if (!restoreTargetList?.pipeline_id) return [];
    return stages
      .filter((s) => s.pipeline_id === restoreTargetList.pipeline_id)
      .sort((a, b) => a.position - b.position);
  }, [restoreTargetList, stages]);

  // "Previous stage/status" option's read-only assignee line: the current
  // assigned_to is who the lead(s) were assigned to pre-archive (archiving
  // never touches assigned_to), so it's shown, not editable, under that option.
  const restoreAssignedToDisplay = useMemo(() => {
    const leadsInRestore = restoreIds
      .map((id) => localLeads.find((l) => l.id === id))
      .filter((l): l is Lead => !!l);
    if (leadsInRestore.length === 0) return null;
    const first = leadsInRestore[0].assigned_to ?? null;
    const sameAssignee = leadsInRestore.every((l) => (l.assigned_to ?? null) === first);
    if (!sameAssignee) return "Assignments stay as they are";
    const name = first ? holderLabel(first, memberNames, memberMap) || first : "Unassigned";
    return `Assigned to ${name}`;
  }, [restoreIds, localLeads, memberNames, memberMap]);

  // Opens the restore dialog for one or more archived leads. Single-lead restores
  // prefill from that lead's archived_from_list_id/archived_from_status snapshot;
  // multi-select bulk restores only prefill when every selected lead shares the same
  // origin — otherwise the picks are left blank and must be made explicitly.
  function openRestoreDialog(ids: string[]) {
    if (ids.length === 0) return;
    const originLeads = ids
      .map((id) => localLeads.find((l) => l.id === id))
      .filter((l): l is Lead => !!l);
    const firstOriginList = originLeads[0]?.archived_from_list_id ?? null;
    const firstOriginStatus = originLeads[0]?.archived_from_status ?? null;
    const sameOrigin =
      originLeads.length === ids.length &&
      originLeads.every(
        (l) => l.archived_from_list_id === firstOriginList && l.archived_from_status === firstOriginStatus,
      );
    let originListId: string | null = null;
    let originStageId: string | null = null;
    if (sameOrigin && firstOriginList && leadLists.some((l) => l.id === firstOriginList)) {
      const originList = leadLists.find((l) => l.id === firstOriginList) ?? null;
      if (firstOriginStatus && originList?.pipeline_id) {
        const originStage = stages.find(
          (s) => s.slug === firstOriginStatus && s.pipeline_id === originList.pipeline_id,
        );
        if (originStage) {
          originListId = firstOriginList;
          originStageId = originStage.id;
        }
      }
    }
    setRestoreIds(ids);
    setRestoreOriginListId(originListId);
    setRestoreOriginStageId(originStageId);
    setRestoreMode(originListId && originStageId ? "previous" : "new");
    setRestoreListId("");
    setRestoreStageId("");
    setRestoreAssignTo("keep");
    setRestoreDialogOpen(true);
  }

  async function handleRestoreConfirm() {
    const targetListId = restoreMode === "previous" ? restoreOriginListId : restoreListId;
    const targetStageId = restoreMode === "previous" ? restoreOriginStageId : restoreStageId;
    if (restoreIds.length === 0 || !targetListId || !targetStageId) return;
    setIsRestoring(true);
    const chunks: string[][] = [];
    for (let i = 0; i < restoreIds.length; i += CHUNK_SIZE) {
      chunks.push(restoreIds.slice(i, i + CHUNK_SIZE));
    }
    let totalRestored = 0;
    try {
      for (const chunk of chunks) {
        const res = await fetch("/api/v1/leads/bulk", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ids: chunk,
            list_id: targetListId,
            stage_id: targetStageId,
            ...(restoreMode === "new" && restoreAssignTo !== "keep" && {
              assigned_to: restoreAssignTo === "unassign" ? null : restoreAssignTo,
            }),
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error?.message || "Couldn't restore leads. Try again.");
        totalRestored += data.data.updated as number;
      }
      toast.success(`Restored ${totalRestored} lead${totalRestored !== 1 ? "s" : ""}`);
      setSelectedIds(new Set());
      setRestoreDialogOpen(false);
      setRestoreIds([]);
      setRestoreMode("new");
      setRestoreOriginListId(null);
      setRestoreOriginStageId(null);
      setRestoreListId("");
      setRestoreStageId("");
      setRestoreAssignTo("keep");
      router.refresh();
      reloadCurrentView(); // EDGEX-146: keep the current view
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't restore leads. Try again.");
    } finally {
      setIsRestoring(false);
    }
  }

  async function handleBulkMove(listIdOverride?: string): Promise<boolean> {
    const idsToMove = Array.from(selectedIds);
    const targetListId = listIdOverride ?? moveListId;
    if (idsToMove.length === 0) {
      toast.error("No leads selected");
      return false;
    }
    if (!targetListId) {
      toast.error("Please select a target list");
      return false;
    }
    if (!listIdOverride && moveTargetIsArchive && !moveArchiveReason.trim()) {
      toast.error("Archive reason is required");
      return false;
    }

    setIsMoveList(true);
    const chunks: string[][] = [];
    for (let i = 0; i < idsToMove.length; i += CHUNK_SIZE) {
      chunks.push(idsToMove.slice(i, i + CHUNK_SIZE));
    }

    let totalMoved = 0;
    try {
      for (let i = 0; i < chunks.length; i++) {
        if (chunks.length > 1) {
          toast.loading(`Moving… chunk ${i + 1}/${chunks.length}`, { id: "bulk-move" });
        }
        const response = await fetch("/api/v1/leads/bulk", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ids: chunks[i],
            list_id: targetListId,
            ...(moveArchiveReason.trim() && { archive_reason: moveArchiveReason.trim() }),
            ...(moveAssignTo !== "keep" && {
              assigned_to: moveAssignTo === "unassign" ? null : moveAssignTo,
            }),
            ...(isGraduateMove && { graduate: true }),
          }),
        });
        const data = await response.json();
        if (!response.ok) {
          throw new Error(moveErrorMessage(data, "Couldn't move leads. Try again."));
        }
        totalMoved += data.data.updated as number;
      }
      // Persist last-used target for smart suggestion (staging only)
      if (routesInOneStep && routeMemoryKey) {
        try {
          if (typeof window !== "undefined") {
            window.localStorage.setItem(
              routeMemoryKey,
              JSON.stringify({
                list_id: targetListId,
                assigned_to: moveAssignTo === "keep" ? null : moveAssignTo === "unassign" ? null : moveAssignTo,
              }),
            );
          }
        } catch {
          // localStorage unavailable — ignore
        }
      }
      const assignedName =
        moveAssignTo !== "keep" && moveAssignTo !== "unassign"
          ? teamMembers.find((m) => m.user_id === moveAssignTo)?.name
          : null;
      const toastMsg = [
        isGraduateMove
          ? `Graduated ${totalMoved} lead${totalMoved !== 1 ? "s" : ""} to Sales Leads`
          : `Moved ${totalMoved} lead${totalMoved !== 1 ? "s" : ""} to ${moveTargetList?.name ?? "list"}`,
        assignedName ? `and assigned to ${assignedName}` : null,
      ]
        .filter(Boolean)
        .join(" ");
      toast.dismiss("bulk-move");
      const movedTo = leadLists.find((l) => l.id === targetListId)?.name;
      if (!isGraduateMove && !assignedName && movedTo) {
        toast.success(`Moved to ${movedTo}`, { description: `${totalMoved.toLocaleString()} lead${totalMoved !== 1 ? "s" : ""} moved` });
      } else {
        toast.success(toastMsg);
      }
      setSelectedIds(new Set());
      setMoveListDialogOpen(false);
      setMoveListId("");
      setMoveArchiveReason("");
      setMoveAssignTo("keep");
      setIsGraduateMove(false);
      router.refresh();
      reloadCurrentView(); // EDGEX-146: keep the current view
      return true;
    } catch (error) {
      toast.dismiss("bulk-move");
      toast.error(error instanceof Error ? error.message : "Couldn't move leads. Try again.");
      return false;
    } finally {
      setIsMoveList(false);
    }
  }

  // Fetches every row matching every active filter (list/funnel/status/search/sort AND
  // the seven secondary toolbar filters, all sent via buildFetchParams and applied
  // server-side) via paginated GET calls — not from `filtered`/localLeads, which is only
  // one page now. Keeps export's pre-PR "export everything matching" behavior.
  async function exportCSV() {
    // Legacy mode: `filtered` already holds every matching row (unchanged pre-PR
    // behavior) — export it directly, synchronously, exactly as before.
    let exportLeads: Lead[];
    if (!serverPaginated) {
      exportLeads = filtered;
    } else {
      setTableLoading(true);
      try {
        const collected: Lead[] = [];
        const PAGE_SIZE = 100;
        const SAFETY_MAX_PAGES = 500;
        for (let page = 1; page <= SAFETY_MAX_PAGES; page++) {
          const params = buildFetchParams(page, PAGE_SIZE, false);
          const res = await fetch(`/api/v1/leads?${params.toString()}`);
          const body = await res.json();
          if (!res.ok || !body.data) throw new Error(body.error?.message || "Couldn't export leads. Try again.");
          collected.push(...(body.data as Lead[]));
          if (body.data.length < PAGE_SIZE || (total > 0 && collected.length >= total)) break;
        }
        exportLeads = collected;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Couldn't export leads. Try again.");
        setTableLoading(false);
        return;
      }
      setTableLoading(false);
    }

    const exportCols = visibleColumns.filter((c) => c.key !== "actions");
    const headers = exportCols.map((c) => c.label);
    const rows = exportLeads.map((lead) =>
      exportCols.map((col): string => {
        switch (col.key) {
          case "name":
            return getLeadFullName(lead, "");
          case "email":
            return lead.email || "";
          case "phone":
            return lead.phone || "";
          case "location":
            return [lead.city, lead.country].filter(Boolean).join(", ");
          case "assigned": {
            const uid = lead.assigned_to;
            return uid ? (memberNames[uid] || (memberMap[uid] ? memberMap[uid].split("@")[0] : "")) : "";
          }
          case "status": {
            const stage = stages.find((s) => s.id === lead.stage_id);
            return stage?.name || lead.status;
          }
          case "source": {
            // Education: the category's label (the list column shows the same). Other industries: form name first, as before.
            if (industryId === "education_consultancy") return sourceDisplayLabel("category", lead.intake_source, sourceLabels);
            const formName = lead.form_config_id ? formMap[lead.form_config_id] : null;
            const src = formName || lead.intake_source;
            return src ? src.replace(/_/g, " ") : "";
          }
          case "source_channel":
            return sourceDisplayLabel("channel", lead.intake_medium, sourceLabels);
          case "source_account":
            return sourceDisplayLabel("account", lead.intake_account, sourceLabels) || lead.form_source || "";
          case "form":
            return lead.form_config_id ? formMap[lead.form_config_id] || "" : "";
          case "medium":
            return lead.intake_medium || "";
          case "campaign":
            return lead.intake_campaign || "";
          case "last_activity":
            return new Date(lead.last_activity_at).toLocaleDateString();
          case "created":
            return new Date(lead.created_at).toLocaleDateString();
          case "updated_at":
            return new Date(lead.updated_at).toLocaleString("en-US", {
              month: "short",
              day: "numeric",
              year: "numeric",
              hour: "numeric",
              minute: "2-digit",
            });
          case "preferred_contact":
            return lead.preferred_contact_method || "";
          case "display_id":
            return lead.display_id || "";
          case "ai_score":
            return lead.ai_score != null ? String(lead.ai_score) : "";
          case "ai_priority":
            return lead.ai_priority || "";
          case "tags":
            return (lead.tags || []).join(", ");
          case "lead_type":
            return lead.lead_type || "lead";
          case "company":
            return lead.company_name || "";
          case "designation":
            return lead.designation || "";
          case "prospect_industry":
            return lead.prospect_industry || "";
          case "salutation":
            return lead.salutation || "";
          case "company_email":
            return lead.company_email || "";
          case "owner": {
            const uid = lead.owner_id;
            return uid ? (memberNames[uid] || (memberMap[uid] ? memberMap[uid].split("@")[0] : "")) : "";
          }
          default:
            if (col.key.startsWith("cf:")) {
              return String(lead.custom_fields?.[col.key.slice(3)] ?? "");
            }
            return "";
        }
      }),
    );
    const csv = [headers, ...rows]
      .map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `leads-${new Date().toISOString().split("T")[0]}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const previewLead = localLeads.find((l) => l.id === previewLeadId) || null;
  const eduPreview = industryId === "education_consultancy";
  const previewRowIndex = previewLeadId ? displayLeads.findIndex((l) => l.id === previewLeadId) : -1;

  // EDGEX-151: the lead detail's prev/next + counter + back link read this (sessionStorage `edgex.leadNav`). Kept current
  // whenever the page of rows changes, so every way into a lead (name click, Open, Expand, ⌘↵) carries the same context.
  useEffect(() => {
    if (!eduPreview || !serverPaginated || tableLoading || displayLeads.length === 0) return;
    const query: Record<string, string> = {};
    buildFetchParams(currentPage, itemsPerPage, false).forEach((v, k) => {
      if (k !== "page" && k !== "pageSize" && k !== "count") query[k] = v;
    });
    writeLeadNav({
      viewLabel: contactsView ? "Contacts" : activeViewLabel,
      href: `${window.location.pathname}${window.location.search}`,
      query,
      page: currentPage,
      pageSize: itemsPerPage,
      ids: displayLeads.map((l) => l.id),
      total: effectiveTotal,
    });
  }, [eduPreview, serverPaginated, tableLoading, displayLeads, buildFetchParams, currentPage, itemsPerPage, activeViewLabel, effectiveTotal, contactsView]);
  // Keep showing the last record while J/K waits for the neighbouring page to arrive (no unmount flicker).
  const shownPreviewLead = previewLead ?? (pendingPreviewEdge.current ? stickyPreviewLead : null);
  useEffect(() => {
    if (previewLead) setStickyPreviewLead(previewLead);
  }, [previewLead]);

  const handlePreviewNavigate = (dir: "next" | "prev") => {
    if (previewRowIndex < 0) return;
    const st = navState({ rowIndex: previewRowIndex, rowCount: displayLeads.length, page: currentPage, pageSize: itemsPerPage, total: effectiveTotal });
    const step = dir === "next" ? st.next : st.prev;
    if (!step) return;
    if (step.kind === "row") {
      setPreviewLeadId(displayLeads[step.index].id);
    } else {
      // End of the loaded page: fetch the neighbouring page, then open its first (J) / last (K) row.
      pendingPreviewEdge.current = { edge: dir === "next" ? "first" : "last", page: step.page, fromFirstId: displayLeads[0]?.id ?? null };
      setCurrentPage(step.page);
    }
  };

  useEffect(() => {
    const p = pendingPreviewEdge.current;
    if (!p || tableLoading || currentPage !== p.page || displayLeads.length === 0) return;
    if (displayLeads[0].id === p.fromFirstId) return; // still the old page
    pendingPreviewEdge.current = null;
    setPreviewLeadId((p.edge === "first" ? displayLeads[0] : displayLeads[displayLeads.length - 1]).id);
  }, [tableLoading, currentPage, displayLeads]);

  // Same list set the table's own Stage control offers this role (admins: all lists; others: no staging/archive),
  // minus staging/archived for the preview (never a destination from here).
  const previewStageLists = (isAdmin ? leadLists : leadLists.filter((l) => !l.is_staging && !l.is_archive)).filter((l) => !l.is_staging && !l.is_archive);
  const handlePreviewStageChange = async (lead: Lead, c: StageChoice) => {
    const before = leads.find((l) => l.id === lead.id) ?? lead;
    const targetList = leadLists.find((l) => l.id === c.listId);
    const stageSlug = stages.find((s) => s.id === c.stageId)?.slug;
    setLocalLeads((prev) =>
      prev.map((l) =>
        l.id === lead.id
          ? {
              ...l,
              list_id: c.listId,
              stage_id: c.stageId,
              ...(c.pipelineId ? { pipeline_id: c.pipelineId } : {}),
              ...(stageSlug ? { status: stageSlug } : {}),
              lead_type: targetList?.slug === "prospects" ? "prospect" : l.lead_type,
              stage_changed_at: new Date().toISOString(),
            }
          : l,
      ),
    );
    try {
      // The route validates stage_id against the lead's CURRENT pipeline unless pipeline_id rides along (cross-list move).
      const res = await fetch(`/api/v1/leads/${lead.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ list_id: c.listId, stage_id: c.stageId, ...(c.pipelineId ? { pipeline_id: c.pipelineId } : {}) }),
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => null);
        throw new Error(moveErrorMessage(errJson, "Couldn't change stage. Try again."));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't change stage. Try again.");
      setLocalLeads((prev) => prev.map((l) => (l.id === lead.id ? { ...before } : l)));
    }
  };

  const handlePreviewAssign = (lead: Lead) => {
    // Same assign flow as the bulk bar, for this one lead (branch-required staging keeps the full dialog).
    setAssignTargetIds([lead.id]);
    if (assignBranchRequired) setAssignDialogOpen(true);
    else setBulkPalette("assign");
  };
  const canAssignFromPreview = viewMode === "normal" && (isAdmin || isTeamScoped) && teamMembers.length > 0;

  // ── Column registry (Phase 2) ─────────────────────────────────────────────
  // Discover custom-field keys across loaded leads.
  const customFieldKeys = useMemo(() => {
    const keySet = new Set<string>();
    localLeads.forEach((lead) => {
      if (lead.custom_fields) {
        Object.keys(lead.custom_fields)
          .filter((k) => !LEGACY_DESTINATION_KEYS.has(k) && !HIDDEN_CUSTOM_KEYS.has(k))
          .forEach((k) => keySet.add(k));
      }
    });
    return Array.from(keySet).sort();
  }, [localLeads]);

  // EDGEX-204: education renamed Medium / Form Source -> Source channel / Source page / account; old saved layouts still load.
  const columnKeyAliases = industryId === "education_consultancy" ? EDUCATION_COLUMN_KEY_ALIASES : undefined;

  // Full column catalog for this industry + discovered custom fields.
  const allColumns = useMemo(
    () => getLeadColumns(industryId, customFieldKeys, maxBranches),
    [industryId, customFieldKeys, maxBranches],
  );

  // Default middle visible keys (anchors name + actions always implicit).
  const defaultMiddleKeys = useMemo(() => {
    const defaults = getDefaultVisibleKeys(industryId, maxBranches);
    const base = defaults.filter(
      (k) => k !== "name" && k !== "actions" && !excludeDefaultVisibleKeys.includes(k),
    );
    const extra = extraDefaultVisibleKeys.filter((k) => !base.includes(k));
    return [...base, ...extra];
  }, [industryId, maxBranches, extraDefaultVisibleKeys, excludeDefaultVisibleKeys]);

  // Managed visible middle keys — initialized to defaults, then loaded from localStorage.
  const [visibleKeys, setVisibleKeys] = useState<string[]>(defaultMiddleKeys);
  const [columnDialogOpen, setColumnDialogOpen] = useState(false);

  // Load saved column prefs after mount to avoid SSR hydration mismatch.
  // Intentionally narrow deps — reload only when tenant/user identity changes.
  useEffect(() => {
    if (!tenantId || !currentUserId) return;
    const cfKeys = Array.from(
      new Set(leads.flatMap((l) => Object.keys(shownCustomFields(l.custom_fields)))),
    ).sort().map((k) => `cf:${k}`);
    const staticKeys = getLeadColumns(industryId, [])
      .filter((c) => !c.required)
      .map((c) => c.key);
    const validKeys = [...staticKeys, ...cfKeys];
    const defKeys = [
      ...getDefaultVisibleKeys(industryId).filter(
        (k) => k !== "name" && k !== "actions" && !excludeDefaultVisibleKeys.includes(k),
      ),
      ...extraDefaultVisibleKeys.filter((k) => k !== "name" && k !== "actions"),
    ];
    setVisibleKeys(loadColumnPrefs(tenantId, currentUserId, validKeys, defKeys, columnPrefsScope, columnKeyAliases));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tenantId, currentUserId]);

  // ── Leads table v2 grid preferences (EDGEX-117) ─────────────────────────────────
  // Order, pins, renames and widths are personal and never touch the Phase 1 unsaved-view bar.
  const v2AllColumns = useMemo(() => (useToolbarV2 ? attachV2(allColumns) : []), [useToolbarV2, allColumns]);
  const v2NameColumn = useMemo(() => v2AllColumns.find((c) => c.key === "name"), [v2AllColumns]);
  const v2DefaultKeys = useMemo(() => {
    const valid = new Set(allColumns.filter((c) => !c.required).map((c) => c.key));
    const base = v2DefaultKeysFor(industryId).filter((k) => valid.has(k) && !excludeDefaultVisibleKeys.includes(k));
    const extra = extraDefaultVisibleKeys.filter((k) => k !== "name" && k !== "actions" && valid.has(k) && !base.includes(k));
    // Archived view: lead with why it is here (Archived from / by / date), Status last.
    const lead = ["archived_from_stage", "archived_by", "archived_at"].filter((k) => extra.includes(k));
    if (lead.length > 0) return [...lead, ...base, ...extra.filter((k) => !lead.includes(k))];
    return [...base, ...extra];
  }, [allColumns, excludeDefaultVisibleKeys, extraDefaultVisibleKeys, industryId]);
  const [gridPrefs, setGridPrefs] = useState<GridPrefs>(() => defaultPrefs(v2DefaultKeys));
  const gridSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Load after mount (SSR-safe), like the legacy prefs. Reload only when identity changes.
  useEffect(() => {
    if (!useToolbarV2 || !tenantId || !currentUserId) return;
    const cfKeys = Array.from(
      new Set(leads.flatMap((l) => Object.keys(shownCustomFields(l.custom_fields)))),
    ).sort().map((k) => `cf:${k}`);
    const staticKeys = getLeadColumns(industryId, []).filter((c) => !c.required).map((c) => c.key);
    setGridPrefs(
      loadGridPrefs({ tenantId, userId: currentUserId, scope: columnPrefsScope, validKeys: [...staticKeys, ...cfKeys], defaultKeys: v2DefaultKeys, aliases: columnKeyAliases }),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [useToolbarV2, tenantId, currentUserId]);

  const updateGridPrefs = useCallback(
    (update: (prev: GridPrefs) => GridPrefs) => {
      setGridPrefs((prev) => {
        const next = update(prev);
        if (tenantId && currentUserId) {
          if (gridSaveTimer.current) clearTimeout(gridSaveTimer.current);
          gridSaveTimer.current = setTimeout(() => saveGridPrefs(tenantId, currentUserId, next, columnPrefsScope), 250);
        }
        return next;
      });
    },
    [tenantId, currentUserId, columnPrefsScope],
  );
  const resetGridPrefs = useCallback(() => {
    if (gridSaveTimer.current) clearTimeout(gridSaveTimer.current);
    clearGridPrefs(tenantId, currentUserId, columnPrefsScope);
    setGridPrefs(defaultPrefs(v2DefaultKeys));
  }, [tenantId, currentUserId, columnPrefsScope, v2DefaultKeys]);

  // Resolve ordered column objects: name anchor → middle → actions anchor.
  const visibleColumns = useMemo<LeadColumn[]>(() => {
    if (useToolbarV2) {
      const map = new Map(v2AllColumns.map((c) => [c.key, c]));
      return [
        ...(v2NameColumn ? [v2NameColumn] : []),
        ...gridPrefs.keys.map((k) => map.get(k)).filter((c): c is LeadColumn => c !== undefined),
      ];
    }
    const colMap = new Map(allColumns.map((c) => [c.key, c]));
    const nameCol = colMap.get("name");
    const actionsCol = colMap.get("actions");
    const middleCols = visibleKeys
      .map((k) => colMap.get(k))
      .filter((c): c is LeadColumn => c !== undefined);
    return [
      ...(nameCol ? [nameCol] : []),
      ...middleCols,
      ...(actionsCol ? [actionsCol] : []),
    ];
  }, [allColumns, visibleKeys, useToolbarV2, v2AllColumns, v2NameColumn, gridPrefs.keys]);

  // Handlers for the column manager dialog.
  function handleColumnApply(keys: string[]) {
    setVisibleKeys(keys);
    saveColumnPrefs(tenantId, currentUserId, keys, columnPrefsScope);
  }

  function handleColumnReset() {
    clearColumnPrefs(tenantId, currentUserId, columnPrefsScope);
    setVisibleKeys(defaultMiddleKeys);
  }

  // Context object passed to registry render functions.
  // Callbacks use stable setters so they don't need to appear in deps.
  const entityMap = useMemo(
    () => Object.fromEntries(entities.map((e) => [e.id, e.name])),
    [entities],
  );

  const branchMap = useMemo(
    () => Object.fromEntries(branches.map((b) => [b.id, b.name])),
    [branches],
  );

  // Position · Branch label for member pickers — education-gated so non-education
  // tenants keep the position-only label unchanged.
  const memberMeta = (userId: string, fallbackRole?: string | null) => {
    const pos = roleLabel(roleMap?.[userId] ?? fallbackRole);
    const branch = industryId === "education_consultancy" ? branchMap[memberBranchMap[userId] ?? ""] : undefined;
    return [pos, branch].filter(Boolean).join(" · ");
  };

  // EDGEX-216: applications of the rows on screen (education only, only while the column is shown, never in the trash view).
  const leadIdsOnPage = useMemo(() => displayLeads.map((l) => l.id), [displayLeads]);
  const applicationSummaries = useLeadApplicationSummaries(
    leadIdsOnPage,
    industryId === "education_consultancy" && viewMode !== "trash" && visibleColumns.some((c) => c.key === "applications"),
  );

  const columnCtx: LeadColumnCtx = useMemo(
    () => ({
      memberMap,
      memberNames,
      formMap,
      sourceLabels,
      entityMap,
      branchMap,
      memberBranchMap,
      roleMap,
      stages,
      industryId,
      selectedIds,
      unreadLeadIds,
      followUpStaleDays,
      onToggleSelect: (id: string) => {
        setSelectedIds((prev) => {
          const next = new Set(prev);
          if (next.has(id)) {
            next.delete(id);
          } else {
            next.add(id);
          }
          return next;
        });
      },
      onPreviewToggle: (id: string) =>
        setPreviewLeadId((prev) => (prev === id ? null : id)),
      onTagUpdate: (leadId: string, tags: string[]) =>
        setLocalLeads((prev) =>
          prev.map((l) => (l.id === leadId ? { ...l, tags } : l)),
        ),
      onTypeUpdate: (leadId: string, type: string) =>
        setLocalLeads((prev) =>
          prev.map((l) => (l.id === leadId ? { ...l, lead_type: type } : l)),
        ),
      leadLists: leadLists.length > 0 ? leadLists : undefined,
      canEditLeads: canEditRows,
      isAdmin,
      assignableMembers:
        industryId !== "education_consultancy"
          ? Array.from(
              new Map(
                (assignableMembers ?? teamMembers.filter((m) => m.canEditLeads !== false)).map((m) => [
                  m.user_id,
                  m,
                ]),
              ).values(),
            )
          : undefined,
      // Inline reassignment from the table (normal view, non-education, admin/owner only).
      // Mirrors onStageChange: optimistic + revert.
      onAssignChange:
        isAdmin && viewMode === "normal" && industryId !== "education_consultancy"
          ? async (leadId: string, memberId: string | null) => {
              setLocalLeads((prev) =>
                prev.map((l) => (l.id === leadId ? { ...l, assigned_to: memberId } : l)),
              );
              try {
                const res = await fetch(`/api/v1/leads/${leadId}`, {
                  method: "PATCH",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ assigned_to: memberId }),
                });
                if (!res.ok) throw new Error("Couldn't reassign. Try again.");
              } catch {
                setLocalLeads((prev) =>
                  prev.map((l) =>
                    l.id === leadId ? { ...(leads.find((orig) => orig.id === leadId) ?? l) } : l,
                  ),
                );
              }
            }
          : undefined,
      // Inline stage change from the table (normal view only). Optimistic + revert,
      // mirroring onListMove. stage_id is editable by non-admins server-side.
      onStageChange:
        canEditRows && viewMode === "normal"
          ? async (leadId: string, stageId: string) => {
              setLocalLeads((prev) =>
                prev.map((l) => (l.id === leadId ? { ...l, stage_id: stageId } : l)),
              );
              try {
                const res = await fetch(`/api/v1/leads/${leadId}`, {
                  method: "PATCH",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ stage_id: stageId }),
                });
                if (!res.ok) throw new Error("Couldn't change stage. Try again.");
              } catch {
                setLocalLeads((prev) =>
                  prev.map((l) =>
                    l.id === leadId ? { ...(leads.find((orig) => orig.id === leadId) ?? l) } : l,
                  ),
                );
              }
            }
          : undefined,
      onListMove: leadLists.length > 0 && canEditRows
        ? async (leadId: string, listId: string, archiveReason?: string) => {
            // Optimistic update
            const targetList = leadLists.find((l) => l.id === listId);
            setLocalLeads((prev) =>
              prev.map((l) =>
                l.id === leadId
                  ? {
                      ...l,
                      list_id: listId,
                      lead_type: targetList?.slug === "prospects" ? "prospect" : "lead",
                      ...(archiveReason ? { archive_reason: archiveReason } : {}),
                    }
                  : l
              )
            );
            try {
              const res = await fetch(`/api/v1/leads/${leadId}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ list_id: listId, ...(archiveReason ? { archive_reason: archiveReason } : {}) }),
              });
              if (!res.ok) {
                const errJson = await res.json().catch(() => null);
                throw new Error(moveErrorMessage(errJson, "Couldn't move lead. Try again."));
              }
            } catch (err) {
              toast.error(err instanceof Error ? err.message : "Couldn't move lead. Try again.");
              // Revert on failure
              setLocalLeads((prev) =>
                prev.map((l) =>
                  l.id === leadId
                    ? { ...leads.find((orig) => orig.id === leadId) ?? l }
                    : l
                )
              );
            }
          }
        : undefined,
      viewMode,
      onRestore:
        viewMode === "trash"
          ? async (leadId: string) => { await restoreLeads([leadId]); }
          : viewMode === "archived"
          ? async (leadId: string) => { openRestoreDialog([leadId]); }
          : undefined,
      openTaskLeadIds,
      applicationsByLead: industryId === "education_consultancy" ? applicationSummaries.data : undefined,
      applicationsError: applicationSummaries.error,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [applicationSummaries.data, applicationSummaries.error, memberMap, memberNames, formMap, sourceLabels, entityMap, branchMap, memberBranchMap, roleMap, stages, industryId, selectedIds, unreadLeadIds, followUpStaleDays, leadLists, viewMode, intakeListId, canEditRows, leads, openTaskLeadIds, assignableMembers, teamMembers, isAdmin],
  );

  // Total column count: signal-bar + 2 anchors (select + avatar) + visible data columns + 1 actions column
  const totalColSpan = 4 + visibleColumns.length;

  // Filter menu config — reuses the exact option arrays / onChange closures from the
  // filter dropdowns below (gating conditions preserved identically).
  const filterDefs: FilterDef[] = [
    ...(sources.length > 0
      ? [
          {
            id: "source",
            label: "Source",
            icon: <GlobeIcon className="h-3.5 w-3.5" />,
            multiple: true,
            value: sourceFilter,
            onChange: (val: string[]) => {
              setSourceFilter(val);
            },
            options: sources.map((s) => ({
              value: s,
              label: `${s}${countSuffix(sourceCounts, s)}`,
              description: `Leads from ${s}`,
            })),
          } satisfies FilterDef,
        ]
      : []),
    ...((isAdmin || isTeamScoped) && counselors.length > 0
      ? [
          {
            id: "counselor",
            label: "Assigned To",
            icon: <UsersIcon className="h-3.5 w-3.5" />,
            multiple: true,
            value: counselorFilter,
            onChange: (val: string[]) => {
              setCounselorFilter(val);
            },
            options: allowedAssigneePositions
              ? [
                  ...(isOfferedByCount(counselorCounts, "unassigned")
                    ? [
                        {
                          value: "unassigned",
                          label: `Unassigned${countSuffix(counselorCounts, "unassigned")}`,
                          description: "Leads not assigned yet",
                        },
                      ]
                    : []),
                  ...counselors
                    .filter(([userId]) => isOfferedByCount(counselorCounts, userId))
                    .map(([userId, email]) => ({
                      value: userId,
                      label: `${memberNames[userId] || email.split("@")[0]}${countSuffix(counselorCounts, userId)}`,
                      description: memberMeta(userId) || email,
                    })),
                ]
              : [
                  {
                    value: "unassigned",
                    label: `Unassigned${countSuffix(counselorCounts, "unassigned")}`,
                    description: "Leads not assigned yet",
                  },
                  ...counselors.map(([userId, email]) => ({
                    value: userId,
                    label: `${memberNames[userId] || email.split("@")[0]}${countSuffix(counselorCounts, userId)}`,
                    description: email,
                  })),
                ],
          } satisfies FilterDef,
        ]
      : []),
    // Server-faceted surfaces (/leads) offer the picker whenever the viewer may use it — it
    // must not depend on whether the 25 LOADED leads happen to have collaborators (the old
    // gate made the whole filter vanish on such a page). Other surfaces keep the map gate.
    ...((isAdmin || isTeamScoped) && counselors.length > 0 && (serverFacetsActive || Object.keys(leadCollaborators).length > 0)
      ? [
          {
            id: "collaborator",
            label: "Collaborators",
            icon: <UserPlusIcon className="h-3.5 w-3.5" />,
            multiple: true,
            value: collaboratorFilter,
            onChange: (val: string[]) => {
              setCollaboratorFilter(val);
            },
            // EVERY team member is offered, regardless of role or count — names never
            // vanish because the active filters narrowed to zero; the count is only a
            // label ("(0)" when nobody matches), biggest first.
            options: sortByCountDesc(
              counselors,
              collaboratorCounts,
              ([userId]) => userId,
              ([userId, email]) => memberNames[userId] || email,
            )
              .map(([userId, email]) => ({
                value: userId,
                label: `${memberNames[userId] || email.split("@")[0]}${countSuffix(collaboratorCounts, userId)}`,
                description: eduStageGated ? (memberMeta(userId) || email) : email,
              }))
              .concat(formerCollaboratorOptions(serverCollaboratorFacet, (id) => id in memberMap).map((o) => ({ ...o, description: "No longer on the team" }))),
          } satisfies FilterDef,
        ]
      : []),
    ...(showTags
      ? [
          {
            id: "tag",
            label: "Tag",
            icon: <TagIcon className="h-3.5 w-3.5" />,
            value: tagFilter,
            onChange: (val: string) => {
              setTagFilter(val);
            },
            options: [
              { value: "all", label: "All Tags", description: "Show all leads" },
              { value: "student", label: "Student", description: "Student leads only" },
            ],
          } satisfies FilterDef,
        ]
      : []),
    ...(showItAgencyFields
      ? [
          {
            id: "industry",
            label: "Industry",
            icon: <BriefcaseIcon className="h-3.5 w-3.5" />,
            value: prospectIndustryFilter,
            onChange: (val: string) => {
              setProspectIndustryFilter(val);
            },
            options: [
              { value: "all", label: "All Industries", description: "Show all leads" },
              ...PROSPECT_INDUSTRIES.map((ind) => ({
                value: ind.value,
                label: ind.label,
                description: `${ind.label} leads`,
              })),
              { value: "__none__", label: "Unspecified", description: "Leads with no industry set" },
            ],
          } satisfies FilterDef,
        ]
      : []),
    {
      id: "created",
      label: "Date created",
      icon: <CalendarIcon className="h-3.5 w-3.5" />,
      searchable: false,
      value: createdFilter,
      onChange: (val: string) => {
        setCreatedFilter(val);
      },
      options: [
        { value: "all", label: "Any time", description: "All time periods" },
        { value: "today", label: "Today", description: "Last 24 hours" },
        { value: "week", label: "Last 7 days", description: "Past week" },
        { value: "month", label: "Last 30 days", description: "Past month" },
      ],
    } satisfies FilterDef,
    {
      id: "status",
      label: "Status",
      searchable: false,
      value: statusFilter,
      onChange: (val: string) => {
        setStatusFilter(val);
        setCurrentPage(1);
      },
      options: statusFilterOptions,
    } satisfies FilterDef,
    ...(hasMultipleForms
      ? [
          {
            id: "form",
            label: "Form",
            value: formFilter,
            onChange: (val: string) => {
              setFormFilter(val);
            },
            options: [
              { value: "all", label: "All Forms", description: "Show leads from all forms" },
              ...formEntries.map(([id, name]) => ({
                value: id,
                label: name,
                description: `Form: ${name}`,
              })),
            ],
          } satisfies FilterDef,
        ]
      : []),
  ];

  // Advanced filters (Phase 3) — field list + option lists, gated identically to
  // filterDefs above so the two toolbars offer the same axes to the same users.
  const advancedVisibleFieldKeys = useMemo(() => {
    const hide = new Set<string>();
    if (!(isAdmin || isTeamScoped)) {
      hide.add("assignees");
      hide.add("collaborators");
    }
    if (!showItAgencyFields) hide.add("industry");
    if (!showTags) hide.add("tags");
    if (!hasMultipleForms) hide.add("form");
    if (leadLists.length === 0) hide.add("stage");
    return hide;
  }, [isAdmin, isTeamScoped, showItAgencyFields, showTags, hasMultipleForms, leadLists]);

  const advancedVisibleFields = useMemo(
    () =>
      Object.values(advancedFilterRegistry).filter(
        (f) => !advancedVisibleFieldKeys.has(f.key) && (!f.industries || (!!industryId && f.industries.includes(industryId)))
      ),
    [advancedFilterRegistry, advancedVisibleFieldKeys, industryId]
  );

  // Values currently selected for `fieldKey` across the advanced filter tree (root +
  // groups). Used below so a Collaborator/Assigned-To chip's label never degrades to
  // a raw uuid: those two option lists intentionally hide zero-count people (matching
  // the legacy toolbar), so a filter combination that leaves an already-selected
  // person at 0 matching leads would otherwise drop them out of `options` entirely —
  // formatChipLabel's optionLabel() falls back to the raw stored value when a value
  // isn't found in `options`, and unlike source/tags/destinations (whose raw value is
  // already a readable string), assignees/collaborators store a uuid. The filter
  // itself was never wrong — only that one chip's label. Groups have no UI path to
  // populate yet (advanced-filter-bar.tsx), scanned anyway since it costs nothing.
  const selectedValuesForField = useCallback(
    (fieldKey: string): string[] => {
      const fromConditions = (conds: FilterCondition[]) =>
        conds
          .filter((c) => c.field === fieldKey)
          .flatMap((c): string[] => {
            if (Array.isArray(c.value)) return c.value.map(String);
            return c.value !== undefined ? [String(c.value)] : [];
          });
      return [
        ...fromConditions(advancedFilters.tree.conditions),
        ...(advancedFilters.tree.groups ?? []).flatMap((g) => fromConditions(g.conditions)),
      ];
    },
    [advancedFilters.tree]
  );

  // Reuses the exact option arrays the legacy filterDefs above compute — same
  // counselors/sources/forms/tags lists, just fed to a different UI. ADVANCED-FILTERS-
  // BRIEF Phase 3 addendum §A: assignees/collaborators must carry counts AND hide
  // zero-count people, matching the legacy filterDefs' "counselor"/"collaborator"
  // entries above byte-for-byte — the bar must not ship with a visible count
  // regression against the toolbar it replaces.
  const advancedFilterOptionOverrides: Partial<Record<string, FilterOption[]>> = useMemo(() => {
    // Values for the Source channel / page-account / campaign pickers: the server's counted values (zero-count values are
    // not offered), or the last list it gave while it cannot count (uncounted, never an empty picker).
    const sourceValueOptions = (
      kind: "channel" | "account" | "campaign",
      facet: FacetOptionLike[] | null,
      lastNames: string[],
      counts: Map<string, number> | null,
    ): FilterOption[] => {
      const names = facet ? facet.map((o) => o.name) : lastNames;
      return names.map((v) => ({
        value: v,
        label: `${kind === "campaign" ? v : sourceDisplayLabel(kind, v, sourceLabels) || v}${countSuffix(counts, v)}`,
      }));
    };
    const selectedAssignees = new Set(selectedValuesForField("assignees"));
    const selectedStages = new Set(selectedValuesForField("stage"));

    return {
      status: statusFilterOptions,
      // Admin-only lists (Migration QC, New Leads, …) hidden from non-admin/owner —
      // same predicate as leads-table's own visibleLists — plus a currently-selected
      // stage stays offered even if it'd otherwise be excluded (same reasoning as
      // assignees/collaborators above: a stale/shared filter link shouldn't degrade
      // that chip's label to a raw uuid). No per-value `color` here (unlike Status,
      // whose color mirrors the real kanban stage color shown elsewhere) — a list's
      // own `color` isn't an established, meaningful color for "Stage" elsewhere in
      // the app, so every Stage chip shares the one default color like most other
      // fields (Source, Assigned To, …), not a different hue per list.
      stage: leadLists
        .filter((l) => isAdmin || (!l.is_staging && !l.is_archive) || selectedStages.has(l.id))
        .map((l) => ({ value: l.id, label: l.name })),
      // Education: the option's label ("Seminar / Event"), not the stored slug ("trade_show"); the value stays the slug.
      source: sources.map((s) => ({
        value: s,
        label: `${wantsSourceFourFacets ? sourceDisplayLabel("category", s, sourceLabels) || s : s}${countSuffix(sourceCounts, s)}`,
      })),
      source_channel: sourceValueOptions("channel", serverChannelFacet, lastChannelNames, channelCounts),
      source_account: sourceValueOptions("account", serverAccountFacet, lastAccountNames, accountCounts),
      source_campaign: sourceValueOptions("campaign", serverCampaignFacet, lastCampaignNames, campaignCounts),
      assignees: [
        ...(isOfferedByCount(counselorCounts, "unassigned", selectedAssignees.has("unassigned"))
          ? [{ value: "unassigned", label: `Unassigned${countSuffix(counselorCounts, "unassigned")}` }]
          : []),
        ...counselors
          // A currently-selected assignee stays offered even at 0 — see
          // selectedValuesForField above — so its chip keeps a real name.
          .filter(([userId]) => isOfferedByCount(counselorCounts, userId, selectedAssignees.has(userId)))
          .map(([userId, email]) => ({
            value: userId,
            label: `${memberNames[userId] || email.split("@")[0]}${countSuffix(counselorCounts, userId)}`,
          })),
        // A selected assignee who is no longer a member (the Home "held by people who left" link): named, never a raw uuid.
        ...Array.from(selectedAssignees)
          .filter((id) => id !== "unassigned" && !counselors.some(([userId]) => userId === id))
          .map((id) => ({ value: id, label: holderLabel(id, memberNames, memberMap) || id })),
      ],
      // Collaborators: every team member is offered, regardless of role or count (an
      // owner/admin who is genuinely a collaborator must be filterable, and a name must
      // never vanish because the active filters narrowed to zero — that read as "the
      // collaborator is missing"). Counts come from the server (the list's own query, see
      // route.ts) and are only a label; biggest first. A selected chip always keeps its name.
      collaborators: sortByCountDesc(
        counselors,
        collaboratorCounts,
        ([userId]) => userId,
        ([userId, email]) => memberNames[userId] || email,
      ).map(([userId, email]) => ({
        value: userId,
        label: `${memberNames[userId] || email.split("@")[0]}${countSuffix(collaboratorCounts, userId)}`,
      })).concat(formerCollaboratorOptions(serverCollaboratorFacet, (id) => id in memberMap)),
      // #1d4ed8 matches TAG_CLASSES_BY_VALUE's blue-700 in columns-registry.tsx
      // (the existing Student/Other tag toggle) — same color, same meaning.
      tags: [{ value: "student", label: "Student", color: "#1d4ed8" }],
      industry: PROSPECT_INDUSTRIES.map((ind) => ({ value: ind.value, label: ind.label })),
      form: formEntries.map(([id, name]) => ({ value: id, label: name })),
      // Destinations: server-computed, tenant-wide (migration 208's `destination`
      // dimension) when serverPaginated + education_consultancy, else the client
      // fallback. Previously had NO entry here at all — this key didn't exist, so
      // the field's value picker rendered permanently empty (see destinationCounts).
      // No selected-value carve-out needed here (unlike assignees/collaborators) —
      // a destination's raw value IS its display string (e.g. "UK"), so falling back
      // to the raw value on a 0-count exclusion is already readable, not a uuid.
      // destinationCounts === null (server can't count under the active filters, e.g. a
      // Stage filter): keep the last enumerated names, uncounted, instead of an empty picker.
      destinations: destinationCounts
        ? Array.from(destinationCounts.entries())
            .filter(([, count]) => count > 0)
            .sort((a, b) => b[1] - a[1])
            .map(([dest, count]) => ({ value: dest, label: `${dest} (${count.toLocaleString()})` }))
        : lastDestinationNames.map((dest) => ({ value: dest, label: dest })),
      // Field of study / Level of study: fixed lists straight from Settings (see
      // eduFieldsOfStudy/eduStudyLevels above) — no counts, no cross-filtering,
      // just the tenant's configured catalog in its configured order. For a
      // non-education tenant, useEduTaxonomy's `enabled: false` above skips the
      // fetch but its useState initializers still hold the hardcoded education
      // fallback lists — these two entries are NOT actually empty then, just
      // inert, because the fields themselves are industries-gated out of the
      // "Add filter" picker for those tenants — see registry/leads.ts's
      // `industries` array. Don't read these overrides directly outside that
      // gate; they carry education-only values regardless of tenant.
      // Heard from: a fixed list (src/lib/filters/heard-from.ts), no counts. Education-only like the fields above (industries-gated in the registry).
      heard_from: HEARD_FROM_OPTIONS.map((o) => ({ value: o.value, label: o.label })),
      field_of_study: eduFieldsOfStudy.map((name) => ({ value: name, label: name })),
      degree_level: eduStudyLevels.map((name) => ({ value: name, label: name })),
      // Intake: same fixed-dropdown reasoning as field_of_study/degree_level
      // above, but composed from the two Settings catalogs (Intake Months x
      // Intake Years) Applications already uses — same "Month Year" join
      // (e.g. "November 2026") the Add lead sheet writes to intake_term.
      // Year-major so the list reads in time order (Jan 2026 … Dec 2026, Jan 2027 …)
      // rather than every year of January before the first February.
      intake_term: buildIntakeTermOptions(eduIntakeMonths, eduIntakeYears),
    };
  }, [
    statusFilterOptions,
    sources,
    sourceCounts,
    sourceLabels,
    wantsSourceFourFacets,
    serverChannelFacet,
    serverAccountFacet,
    serverCampaignFacet,
    lastChannelNames,
    lastAccountNames,
    lastCampaignNames,
    channelCounts,
    accountCounts,
    campaignCounts,
    counselorCounts,
    counselors,
    memberNames,
    collaboratorCounts,
    serverCollaboratorFacet,
    memberMap,
    formEntries,
    destinationCounts,
    lastDestinationNames,
    selectedValuesForField,
    leadLists,
    isAdmin,
    eduFieldsOfStudy,
    eduStudyLevels,
    eduIntakeMonths,
    eduIntakeYears,
  ]);

  // "+ Add filter" renders separately in row 1 (see the toolbar JSX below) while
  // its resulting chips render in row 2's AdvancedFilterBar (hideAddButton) —
  // both need the same option-resolving function, so it's hoisted here rather
  // than left inside AdvancedFilterBar's own internal instance.
  const { getOptions: advancedGetOptions } = useFilterOptions(advancedFilterOptionOverrides);

  function handleAddAdvancedFilter(condition: FilterCondition) {
    // Routed through handleAdvancedFilterChange (not advancedFilters.setTree
    // directly) — it needs to see this against displayFilterTree, not the real
    // tree, so a fresh Stage pick while a tab is locked is correctly detected as
    // a divergence from that tab, same as editing the synthetic chip in place.
    // addOrMergeCondition (not a bare append) — picking the same field twice via
    // "+ Add filter" (e.g. Stage: Pre-qualified, then Stage: Qualified) must fold
    // into one is_any_of condition, not two AND'd conditions that can never both
    // match the same lead.
    handleAdvancedFilterChange({ ...displayFilterTree, conditions: addOrMergeCondition(displayFilterTree.conditions, condition) });
  }

  // Column menu → "Filter by …": asks the toolbar's Filter menu to open on a field.
  const [filterRequest, setFilterRequest] = useState<{ fieldKey: string; nonce: number } | null>(null);

  // "This scope, no extra filters": the locked Stage tab's synthetic chip, or nothing.
  const toolbarScopeTree: FilterTree = useMemo(
    () => ({
      conjunction: "and",
      conditions: displayFilterTree.conditions.filter((c) => c.id === SYNTHETIC_STAGE_ID),
    }),
    [displayFilterTree]
  );

  // Per-option numbers for the Pick-values panel. Assignee/source/collaborator/destination counts
  // are the scope-aware facet maps the table already holds. Stage has no facet, so it is counted
  // lazily through the table's own list endpoint (same role/branch/own scoping as the rows) — and
  // a failed count is simply omitted, never guessed.
  const toolbarStageCountLoader: CountLoader = useMemo(
    () => ({
      supports: (fieldKey) => fieldKey === "stage",
      load: async (_fieldKey, signal) => {
        const tree = treeWithoutField(advancedFilters.tree, "stage");
        const entries = await Promise.all(
          leadLists.map(async (l) => [l.id, await fetchLeadCount({ listSlug: l.slug, tree }, signal)] as const)
        );
        const counted = entries.filter((e): e is readonly [string, number] => e[1] !== null);
        return counted.length > 0 ? new Map(counted) : null;
      },
    }),
    [advancedFilters.tree, leadLists]
  );
  const toolbarOptionContext: OptionContext = useMemo(
    () => ({
      getOptions: advancedGetOptions,
      countSources: {
        assignees: counselorCounts,
        collaborators: collaboratorCounts,
        source: sourceCounts,
        source_channel: channelCounts,
        source_account: accountCounts,
        source_campaign: campaignCounts,
        destinations: destinationCounts,
      },
      countLoader: toolbarStageCountLoader,
      // EDGEX-229: City / Country / Location suggest values already in the visible leads (no counts).
      suggestionLoader: leadSuggestionLoader,
      optionColors: {
        stage: new Map(leadLists.map((l) => [l.id, stageDotColor(l)])),
      },
    }),
    [advancedGetOptions, counselorCounts, collaboratorCounts, sourceCounts, channelCounts, accountCounts, campaignCounts, destinationCounts, toolbarStageCountLoader, leadLists]
  );

  return (
    <div className="relative flex flex-1 min-h-0 gap-0">
      {/* Main Table Section - shrinks when preview is open (non-education); education's record preview floats over it */}
      <div className="flex flex-col flex-1 min-h-0 min-w-0 gap-1 overflow-hidden">
        {pageHeading && !useToolbarV2 && <PageTitle className={pageHeadingClassName}>{pageHeading}</PageTitle>}
        {pageSubheading && !useToolbarV2 && (
          <p className="shrink-0 text-sm text-muted-foreground mb-4 pr-6">{pageSubheading}</p>
        )}
        {beforeTable}

      {useToolbarV2 && (
        <LeadsToolbar
          key={`${activeListSlug ?? activeFunnelKey ?? "all"}:${viewMode}`}
          onActiveViewLabel={setActiveViewLabel}
          title={!pageHeading || pageHeading === "All Leads" ? "Leads" : pageHeading}
          description={pageSubheading}
          total={effectiveTotal}
          titleActions={
            <>
              {canExport && (
                <button type="button" onClick={exportCSV} className={CTRL_BORDERED}>
                  <DownloadIcon className="size-4" />
                  Export
                </button>
              )}
              {canImport && (
                <Link href={importHref} className={CTRL_BORDERED}>
                  <UploadIcon className="size-4" />
                  {importLabel}
                </Link>
              )}
              {canCreateLead && tenantId && (
                <Button variant="create" size="create" onClick={() => setAddLeadOpen(true)}>
                  <PlusIcon />
                  Add lead
                </Button>
              )}
            </>
          }
          viewActions={
            <>
              {view === "board" && isAdmin && boardConfig?.kind === "list" && (
                <button type="button" onClick={() => setManageStatusesOpen(true)} className={CTRL} data-testid="manage-statuses">
                  <SlidersHorizontalIcon className="size-4" />
                  Manage statuses
                </button>
              )}
              {view === "board" ? (
                // A disabled button fires no pointer events, so the tooltip hangs off a
                // focusable wrapper span instead (EDGEX-216).
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span tabIndex={0} className="inline-flex" data-testid="view-settings-disabled-hint">
                        <button
                          type="button"
                          disabled
                          aria-label="View settings (List view only)"
                          className={`${CTRL} pointer-events-none cursor-not-allowed opacity-50`}
                          data-testid="view-settings-trigger"
                        >
                          <SlidersHorizontalIcon className="size-4" />
                          View settings
                          <CaretDownIcon className="size-3.5 text-ds-faint" />
                        </button>
                      </span>
                    </TooltipTrigger>
                    <TooltipContent>List view only</TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              ) : (
              <ColumnsPopover
                trigger={
                  <button type="button" className={CTRL} data-testid="view-settings-trigger">
                    <SlidersHorizontalIcon className="size-4" />
                    View settings
                    <CaretDownIcon className="size-3.5 text-ds-faint" />
                  </button>
                }
                columns={v2AllColumns.filter((c) => !c.required)}
                layout={{ keys: gridPrefs.keys, pins: gridPrefs.pins }}
                titleFor={(c) => gridPrefs.labels[c.key] ?? c.v2?.label ?? c.label}
                onLayoutChange={(next) => updateGridPrefs((p) => ({ ...p, keys: next.keys, pins: next.pins }))}
                onReset={resetGridPrefs}
              />
              )}
            </>
          }
          viewToggle={boardAvailable ? { value: view, onChange: changeView } : undefined}
          search={{ value: search, onChange: setSearch, loading: tableLoading, label: contactsView ? "Search contacts" : undefined }}
          sortControl={
            <SortControl
              sort={{ field: sortField, direction: sortDirection }}
              onChange={(next) => {
                setSortField(next.field as SortField);
                setSortDirection(next.direction);
              }}
            />
          }
          filter={{
            fields: advancedVisibleFields,
            tree: displayFilterTree,
            onChange: handleAdvancedFilterChange,
            ctx: toolbarOptionContext,
            maxConditions: DEFAULT_MAX_CONDITIONS,
          }}
          scopeTree={toolbarScopeTree}
          filterRequest={filterRequest}
          sort={{ field: sortField, direction: sortDirection }}
          onSortChange={(next) => {
            setSortField(next.field as SortField);
            setSortDirection(next.direction);
          }}
          savedViewsEnabled={hasSavedLeadFilters}
          views={{
            currentUserId,
            noun: contactsView ? "contacts" : undefined,
            applicationsListId: leadLists.find((l) => l.slug === "applications")?.id ?? null,
            archiveSlug: leadLists.find((l) => l.is_archive && l.slug !== "delete")?.slug ?? null,
            trashSlug: leadLists.find((l) => l.slug === "delete")?.slug ?? null,
            onOpenList: (slug) => router.push(`/leads?list=${slug}`),
            registry: advancedFilterRegistry,
          }}
        />
      )}

      {/* Enhanced Toolbar - matching pipeline style */}
      {!useToolbarV2 && (
      <div className="shrink-0">
        {/* Top Row: Search + Actions */}
        <div className="flex flex-wrap items-center gap-3 p-3">
          {/* Lead count — server total for every active filter, including the seven
              secondary toolbar filters (all server-side; see buildFetchParams). */}
          <div className="text-sm font-medium text-muted-foreground shrink-0">
            {effectiveTotal} {contactsView ? "Contact" : "Lead"}{effectiveTotal !== 1 ? "s" : ""}
          </div>

          {/* Search — debounced 300ms, hits GET /api/v1/leads server-side (not a client
              array filter): searches every matching lead, not just the loaded page. */}
          <div className="relative w-60">
            <MagnifyingGlassIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3 w-3 text-gray-400" />
            <input
              type="text"
              placeholder={contactsView ? "Search contacts..." : "Search leads..."}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full h-7 pl-7 pr-3 rounded-[8px] border border-gray-300 bg-white text-xs text-gray-600 placeholder:text-gray-400 outline-none focus:ring-1 focus:ring-ring"
            />
            {tableLoading && (
              <span className="absolute right-2 top-1/2 -translate-y-1/2 h-3 w-3 animate-spin rounded-full border-2 border-gray-300 border-t-gray-500" />
            )}
          </div>

          {/* Edit columns — placed right after the search bar */}
          <button
            type="button"
            onClick={() => setColumnDialogOpen(true)}
            className={TOOLBAR_BTN}
          >
            <ColumnsIcon className="h-3 w-3 shrink-0" />
            <span>Edit columns</span>
          </button>

          {/* Kanban toggle — active list's own pipeline, or (it_agency) the whole funnel */}
          {hasListPipeline && (activeListSlug || activeFunnelKey) && (
            <button
              type="button"
              onClick={() => router.push(
                activeListSlug
                  ? `/leads?list=${activeListSlug}&view=kanban`
                  : `/leads?funnel=${activeFunnelKey}&view=kanban`
              )}
              className={TOOLBAR_BTN}
            >
              <ColumnsIcon className="h-3 w-3 shrink-0" />
              <span>Kanban view</span>
            </button>
          )}

          <div className="flex-1" />

          {/* Filter trigger — stays in row 1 in both modes, matching where it's
              always lived. Legacy: the FilterMenu button itself. Advanced: just
              the "+ Add filter" trigger — the resulting chips render in row 2's
              AdvancedFilterBar (hideAddButton), not here. */}
          {!advancedFiltersEnabled ? (
            <FilterMenu filters={filterDefs} activeCount={activeFiltersCount} onClearAll={clearFilters} />
          ) : (
            <>
              <AddFilterButton
                fields={advancedVisibleFields}
                getOptions={advancedGetOptions}
                onAdd={handleAddAdvancedFilter}
                disabled={displayFilterTree.conditions.length >= DEFAULT_MAX_CONDITIONS}
              />
              {/* Saved (named) filters — education_consultancy. Private to the signed-in user (migration 279). */}
              {hasSavedLeadFilters && (
                <SavedFiltersMenu
                  tree={displayFilterTree}
                  registry={advancedFilterRegistry}
                  onApply={handleAdvancedFilterChange}
                  className={TOOLBAR_BTN}
                />
              )}
            </>
          )}

          {/* Sort — row 1 in both modes, next to the filter trigger. */}
          <SortPopover
            sortField={sortField}
            sortDirection={sortDirection}
            setSortField={setSortField}
            setSortDirection={setSortDirection}
            industryId={industryId}
            align="end"
            extended={serverPaginated}
          />

          {/* Export — owner/admin always; members only if their position grants it */}
          {canExport && (
            <button
              type="button"
              onClick={exportCSV}
              className={TOOLBAR_BTN}
            >
              <DownloadIcon className="h-3 w-3 shrink-0" />
              Export
            </button>
          )}

          {canImport && (
            <Link href={importHref} className={TOOLBAR_BTN}>
              <UploadIcon className="h-3 w-3 shrink-0" />
              {importLabel}
            </Link>
          )}

          {/* Add lead Button */}
          {canCreateLead && tenantId && (
            <button
              type="button"
              onClick={() => setAddLeadOpen(true)}
              className="inline-flex items-center gap-1.5 h-7 px-2.5 text-xs font-medium rounded-[8px] transition-colors bg-[#0f0f10] text-white hover:bg-[#0f0f10]/90"
            >
              <PlusIcon className="h-3 w-3 shrink-0" />
              Add lead
            </button>
          )}
        </div>

        {/* Chips row — advanced mode, active filters (real OR the synthetic
            current-tab Stage chip) only. Sort moved back to row 1; this row now
            only ever holds chips + Clear all, so — like the legacy chips row
            below — it stays hidden entirely until there's something to show,
            rather than sitting there empty with just a divider line. */}
        {showAdvancedFilterChips && (
          <>
            <div className="h-px bg-border" />
            <div className="flex flex-wrap items-center gap-1.5 px-3 py-2">
              <AdvancedFilterBar
                entity="leads"
                fields={advancedVisibleFields}
                value={displayFilterTree}
                onChange={handleAdvancedFilterChange}
                allowGroups={false}
                optionOverrides={advancedFilterOptionOverrides}
                hideAddButton
              />
            </div>
          </>
        )}

        {/* Chips row — active filters only, replaces the old always-visible pill row.
            Flag-off (legacy) only — advanced mode's chips render in the row above. */}
        {!advancedFiltersEnabled && activeFiltersCount > 0 && (
          <>
            <div className="h-px bg-border" />
            <FilterChips filters={filterDefs} onClearAll={clearFilters} />
          </>
        )}
      </div>
      )}

      {!useToolbarV2 && (
      <>
      {/* Bulk Action Bar - animated container between filters and table */}
      <div
        className={`shrink-0 overflow-hidden transition-all duration-300 ease-out ${
          selectedCount > 0 ? 'max-h-[52px] opacity-100' : 'max-h-0 opacity-0'
        }`}
      >
        <div className="flex items-center justify-between px-4 py-2 bg-white rounded-lg border border-gray-200">
          <span className="text-sm font-medium text-gray-700">
            {selectedCount} lead{selectedCount !== 1 ? "s" : ""} selected
          </span>
          <div className="flex items-center gap-1">
            {viewMode !== "normal" ? (
              <>
                {isAdmin && (
                  <button
                    onClick={() =>
                      viewMode === "archived"
                        ? openRestoreDialog(Array.from(selectedIds))
                        : restoreLeads(Array.from(selectedIds))
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm text-gray-600 hover:text-emerald-700 hover:bg-emerald-50 rounded transition-colors"
                  >
                    <ArrowCounterClockwiseIcon className="h-4 w-4" />
                    Restore
                  </button>
                )}
                {viewMode === "archived" && (
                  <button
                    onClick={() => setDeleteDialogOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm text-gray-600 hover:text-red-600 hover:bg-red-50 rounded transition-colors"
                  >
                    <TrashIcon className="h-4 w-4" />
                    Delete
                  </button>
                )}
                <div className="w-px h-4 bg-gray-200 mx-1" />
                <button
                  onClick={() => setSelectedIds(new Set())}
                  className="p-1.5 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded transition-colors"
                  aria-label="Deselect all"
                >
                  <XIcon className="h-4 w-4" />
                </button>
              </>
            ) : (
            <>
            {hasOutreach && !isStagingView && (
              <button
                onClick={() => setBulkEnrollOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm text-gray-600 hover:text-gray-900 hover:bg-gray-100 rounded transition-colors"
              >
                <GitBranchIcon className="h-4 w-4" />
                Add to a message plan
              </button>
            )}
            {(isAdmin || isTeamScoped) && teamMembers.length > 0 && (
              <button
                onClick={() => setAssignDialogOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm text-gray-600 hover:text-gray-900 hover:bg-gray-100 rounded transition-colors"
              >
                <UserPlusIcon className="h-4 w-4" />
                Assign
              </button>
            )}
            {isAdmin && !isStagingView && showBranches && branches.length > 0 && (
              <button
                onClick={() => setBranchAssignDialogOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm text-gray-600 hover:text-gray-900 hover:bg-gray-100 rounded transition-colors"
              >
                <BuildingsIcon className="h-4 w-4" />
                Branch
              </button>
            )}
            {(isAdmin || isTeamScoped) && canGraduate && (
              <button
                onClick={() => {
                  setMoveArchiveReason("");
                  setMoveAssignTo("keep");
                  setMoveListId(graduateTargetList!.id);
                  setIsGraduateMove(true);
                  setMoveListDialogOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm text-gray-600 hover:text-emerald-600 hover:bg-emerald-50 rounded transition-colors"
              >
                <ArrowCircleUpIcon className="h-4 w-4" />
                Graduate → Sales Leads
              </button>
            )}
            {(isAdmin || isTeamScoped) && archivedList && (
              <button
                onClick={() => {
                  setMoveArchiveReason("");
                  setMoveAssignTo("keep");
                  setIsGraduateMove(false);
                  setMoveListId(archivedList.id);
                  setMoveListDialogOpen(true);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm text-gray-600 hover:text-amber-600 hover:bg-amber-50 rounded transition-colors"
              >
                <ArchiveIcon className="h-4 w-4" />
                Archive
              </button>
            )}
            {isAdmin && !isStagingView && selectedCount === 2 && (
              <button
                onClick={() => setMergeDialogOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm text-gray-600 hover:text-indigo-600 hover:bg-indigo-50 rounded transition-colors"
              >
                <GitMergeIcon className="h-4 w-4" />
                Merge
              </button>
            )}
            {(isAdmin || isTeamScoped) && (
              <button
                onClick={() => setDeleteDialogOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm text-gray-600 hover:text-red-600 hover:bg-red-50 rounded transition-colors"
              >
                <TrashIcon className="h-4 w-4" />
                Delete
              </button>
            )}
            <div className="w-px h-4 bg-gray-200 mx-1" />
            <button
              onClick={() => setSelectedIds(new Set())}
              className="p-1.5 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded transition-colors"
              aria-label="Deselect all"
            >
              <XIcon className="h-4 w-4" />
            </button>
            </>
            )}
          </div>
        </div>
      </div>

      {/* Select-all-results banner: shown when the current page is fully selected but more
          matching leads exist. The escalation to "all N" resolves ids via
          selectAllMatching()'s paginated fetch (never a client-held id array) — safe
          under any combination of filters, since every toolbar filter (including the
          seven secondary ones) is sent server-side via buildFetchParams. */}
      {allSelected && effectiveTotal > paginatedLeads.length && (
        <div className="shrink-0 flex items-center justify-center gap-2 px-4 py-2 bg-blue-50 border border-blue-200 rounded-lg text-sm text-blue-700">
          {allResultsSelected ? (
            <>
              <span>All <strong>{effectiveTotal}</strong> leads are selected.</span>
              <button
                onClick={() => setSelectedIds(new Set())}
                className="underline font-medium hover:text-blue-900"
              >
                Clear selection
              </button>
            </>
          ) : (
            <>
              <span>All <strong>{paginatedLeads.length}</strong> leads on this page are selected.</span>
              <button
                onClick={serverPaginated ? selectAllMatching : () => setSelectedIds(new Set(filtered.map((l) => l.id)))}
                className="underline font-medium hover:text-blue-900"
              >
                Select all {effectiveTotal} leads
              </button>
            </>
          )}
        </div>
      )}

      </>
      )}

      {useToolbarV2 && boardConfig && view === "board" && (
        <div className={`${LIST_PAGE_FRAME.body} ${LIST_PAGE_FRAME.boardTop}`} data-testid="leads-board-body">
          {boardConfig.kind === "list" ? (
            <EmbeddedKanbanBoard
              mode="list"
              embedded
              embeddedParams={boardParams}
              embeddedNoStatus
              stages={boardConfig.stages}
              listSlug={boardConfig.listSlug}
              initialColumns={{}}
              role={role}
              userId={currentUserId ?? ""}
              tenantId={tenantId ?? ""}
              pipelineId={boardConfig.pipeline.id}
              teamMembersData={teamMembers}
              entities={entities}
              entityLabel={entityLabel}
              industryId={industryId}
              canEditLeads={canEditLeads}
              restrictToSelf={boardConfig.restrictToSelf}
              isTeamScoped={isTeamScoped}
              leadCollaborators={leadCollaborators}
              formMap={formMap}
            />
          ) : (
            <EmbeddedFunnelBoard
              embedded
              embeddedParams={boardParams}
              lists={boardConfig.lists}
              initialColumns={{}}
              canEdit={canEditLeads ?? role !== "viewer"}
              restrictToSelf={boardConfig.restrictToSelf}
              userId={currentUserId ?? ""}
              industryId={industryId}
              bypassQualification={boardConfig.bypassQualification}
              teamMembers={teamMembers}
            />
          )}
          {isAdmin && boardConfig.kind === "list" && (
            <PipelineSettingsModal
              open={manageStatusesOpen}
              onClose={() => setManageStatusesOpen(false)}
              pipeline={boardConfig.pipeline}
              listStageMode
              statusMode
            />
          )}
        </div>
      )}

      {useToolbarV2 && v2NameColumn && view !== "board" && (
        <div className={LIST_PAGE_FRAME.body} data-testid="leads-list-body">
          <LeadsGrid
            noun={contactsView ? "contacts" : "leads"}
            leads={displayLeads}
            nameColumn={v2NameColumn}
            columns={visibleColumns.filter((c) => c.key !== "name")}
            ctx={columnCtx}
            layout={{ keys: gridPrefs.keys, pins: gridPrefs.pins }}
            widths={gridPrefs.widths}
            labels={gridPrefs.labels}
            onWidthChange={(key, width) => updateGridPrefs((p) => ({ ...p, widths: { ...p.widths, [key]: width } }))}
            onWidthCommit={() => {}}
            onLayoutChange={(next) => updateGridPrefs((p) => ({ ...p, keys: next.keys, pins: next.pins }))}
            onRename={(key, label) =>
              updateGridPrefs((p) => {
                const labels = { ...p.labels };
                if (label) labels[key] = label;
                else delete labels[key];
                return { ...p, labels };
              })
            }
            selectedIds={selectedIds}
            previewedId={eduPreview ? previewLeadId : null}
            allSelected={allSelected}
            someSelected={someSelected}
            onToggleSelect={toggleSelect}
            onToggleSelectAll={toggleSelectAll}
            sort={{ field: sortField, direction: sortDirection }}
            onSort={(key, direction) => {
              setSortField(key as SortField);
              setSortDirection(direction);
            }}
            filterFieldKeys={new Set(advancedVisibleFields.map((f) => f.key))}
            onFilterRequest={(fieldKey) => setFilterRequest({ fieldKey, nonce: Date.now() })}
            total={effectiveTotal}
            counsellors={countCounsellors(serverAssigneeFacet)}
            stages={serverSummary?.stages ?? null}
            needFollowUp={serverSummary?.needFollowUp ?? null}
            loading={tableLoading}
            emptyState={
              <GridEmptyState
                variant={emptyVariant({
                  hasUserFilters: displayFilterTree.conditions.some((c) => c.id !== SYNTHETIC_STAGE_ID),
                  hasSearch: search.trim() !== "",
                  viewMode,
                })}
                onClearFilters={() => {
                  setSearch("");
                  handleAdvancedFilterChange({ ...displayFilterTree, conditions: displayFilterTree.conditions.filter((c) => c.id === SYNTHETIC_STAGE_ID) });
                }}
                onClearSearch={() => setSearch("")}
                onAddLead={canCreateLead && tenantId ? () => setAddLeadOpen(true) : undefined}
              />
            }
          />
          <GridPagination
            total={effectiveTotal}
            start={startIndex}
            end={endIndex}
            page={currentPage}
            totalPages={totalPages}
            pageSize={itemsPerPage}
            onPage={setCurrentPage}
            onPageSize={(n) => {
              setItemsPerPage(n);
              setCurrentPage(1);
            }}
          />
          <BulkBar
            selectedCount={selectedCount}
            effectiveTotal={effectiveTotal}
            actions={getBulkBarActions({
              viewMode,
              isAdmin,
              isTeamScoped,
              selectedCount,
              teamMemberCount: teamMembers.length,
              isStagingView,
              hasOutreach,
              showBranches,
              branchCount: branches.length,
              canGraduate,
              hasArchiveList: !!archivedList,
              pageFullySelected: allSelected,
              pageCount: paginatedLeads.length,
              effectiveTotal,
              allResultsSelected,
            })}
            handlers={{
              onMoveStage: () => {
                setMoveArchiveReason("");
                setMoveAssignTo("keep");
                setIsGraduateMove(false);
                setMoveListId("");
                // Staging views route leads with an assignee in the same step: keep the full dialog there.
                if (routesInOneStep) setMoveListDialogOpen(true);
                else setBulkPalette("stage");
              },
              // Branch-required staging assigns (branch + stage + assignee) keep the full dialog.
              onAssign: () => (assignBranchRequired ? setAssignDialogOpen(true) : setBulkPalette("assign")),
              onAddTag: () => setBulkPalette("tag"),
              onArchive: () => {
                if (!archivedList) return;
                setMoveArchiveReason("");
                setMoveAssignTo("keep");
                setIsGraduateMove(false);
                setMoveListId(archivedList.id);
                setMoveListDialogOpen(true);
              },
              onRestore: () => (viewMode === "archived" ? openRestoreDialog(Array.from(selectedIds)) : restoreLeads(Array.from(selectedIds))),
              onDeleteForever: () => setDeleteDialogOpen(true),
              onEnroll: () => setBulkEnrollOpen(true),
              onBranch: () => setBranchAssignDialogOpen(true),
              onGraduate: () => {
                if (!graduateTargetList) return;
                setMoveArchiveReason("");
                setMoveAssignTo("keep");
                setMoveListId(graduateTargetList.id);
                setIsGraduateMove(true);
                setMoveListDialogOpen(true);
              },
              onMerge: () => setMergeDialogOpen(true),
              onDelete: () => setDeleteDialogOpen(true),
              onSelectAllMatching: serverPaginated ? selectAllMatching : () => setSelectedIds(new Set(filtered.map((l) => l.id))),
              onClear: () => setSelectedIds(new Set()),
            }}
          />
        </div>
      )}

      {!useToolbarV2 && (
      <>
      {/* Table - Compact style with sticky header and horizontal scroll */}
      <div className="flex-1 min-h-0 bg-white flex flex-col overflow-hidden">
        <div className="flex-1 min-h-0 overflow-auto">
          {/* w-max lets the table grow past the scroll container when column widths demand it
              (e.g. a manually-widened Name column) instead of being pinned to exactly 100% of
              the container and forced to steal width from other columns. min-w-[max(...)] keeps
              the old floor: fill the container on wide screens, never shrink below 900px on narrow ones. */}
          <table className="w-max min-w-[max(900px,100%)]">
          <thead className="sticky top-0 z-10 [&_th]:shadow-[inset_0_1px_0_0_#e5e7eb,inset_0_-1px_0_0_#e5e7eb]">
            <tr className="bg-gray-50">
              {/* Anchor: follow-up/callback-due row-signal bar (education_consultancy only) */}
              <th className="p-0 w-1"></th>
              {/* Anchor: select checkbox */}
              <th className="pl-3 pr-1 py-2 text-left w-10">
                <Checkbox
                  checked={someSelected ? "indeterminate" : allSelected}
                  onCheckedChange={toggleSelectAll}
                  aria-label="Select all"
                />
              </th>
              {/* Anchor: ⋯ hover slot */}
              <th className="px-1 py-2 w-7"></th>
              {/* Anchor: avatar */}
              <th className="px-2 py-2 text-left w-8"></th>
              {/* Data columns from registry */}
              {visibleColumns.map((col) => {
                // Header sort: server-paginated lists only (the server does the sorting), and only for columns
                // that map to a real stored value.
                const headerSortField = serverPaginated ? COLUMN_SORT_FIELD[col.key] : undefined;
                return withResizableTh(
                  col,
                  columnCtx,
                  columnWidths[col.key],
                  handleColumnResizeStart,
                  headerSortField
                    ? { active: sortField === headerSortField, direction: sortDirection, onClick: () => handleHeaderSort(headerSortField) }
                    : undefined,
                );
              })}
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {displayLeads.length === 0 ? (
              <tr>
                <td
                  colSpan={totalColSpan}
                  className="text-center py-12 text-gray-500"
                >
                  <p>No leads found</p>
                  <p className="text-sm mt-1">Try adjusting your search or filters</p>
                </td>
              </tr>
            ) : (
              displayLeads.map((lead) => {
                const isSelected = selectedIds.has(lead.id);
                const initials = getLeadInitials(lead);

                // Row-signal bar (education_consultancy only, migration 250/251):
                // full-row-height colored bar at the row's left edge — red for
                // callback-due, amber for follow-up-needed, callback-due wins if
                // both apply. Same tooltip content the old dot used to carry.
                const callbackDue = industryId === "education_consultancy" && isCallbackDue(lead);
                const followUpLabel =
                  industryId === "education_consultancy"
                    ? followUpBadgeLabel(lead, followUpStaleDays ?? FALLBACK_FOLLOW_UP_STALE_DAYS)
                    : null;
                const signalLabel = callbackDue ? "Callback due" : followUpLabel;
                const signalColor = callbackDue ? "bg-red-500" : followUpLabel ? "bg-amber-500" : null;

                return (
                  <tr
                    key={lead.id}
                    className={`group relative hover:bg-gray-50 transition-colors ${isSelected || (eduPreview && lead.id === previewLeadId) ? "bg-blue-50" : ""}`}
                  >
                    {/* Anchor: follow-up/callback-due row-signal bar */}
                    <td className="p-0 w-1 relative" onClick={(e) => e.stopPropagation()}>
                      {signalColor && (
                        <span
                          className={`absolute left-0 top-0 bottom-0 w-1 ${signalColor}`}
                          role="img"
                          aria-label={signalLabel ?? undefined}
                          title={signalLabel ?? undefined}
                        />
                      )}
                    </td>
                    {/* Anchor: select checkbox */}
                    <td className="pl-3 pr-1 py-1.5" onClick={(e) => e.stopPropagation()}>
                      <Checkbox
                        checked={isSelected}
                        onCheckedChange={() => toggleSelect(lead.id)}
                        aria-label={`Select ${lead.first_name} ${lead.last_name}`}
                      />
                    </td>
                    {/* Anchor: ⋯ hover slot */}
                    <td className="px-1 py-1.5 w-7" onClick={(e) => e.stopPropagation()}>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            type="button"
                            aria-label="Row actions"
                            className="h-6 w-6 rounded flex items-center justify-center text-gray-400 hover:text-gray-700 hover:bg-gray-100 transition-all opacity-0 group-hover:opacity-100 data-[state=open]:opacity-100"
                          >
                            <DotsThreeIcon className="h-3.5 w-3.5" />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="start">
                          <DropdownMenuItem onClick={() => columnCtx.onPreviewToggle(lead.id)}>
                            <EyeIcon className="h-4 w-4 mr-2" />
                            Preview
                          </DropdownMenuItem>
                          <DropdownMenuItem onClick={() => router.push(`/leads/${lead.id}?edit=1`)}>
                            <PencilSimpleIcon className="h-4 w-4 mr-2" />
                            Edit
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </td>
                    {/* Anchor: avatar */}
                    <td className="px-2 py-1.5">
                      <div className="h-6 w-6 rounded-full flex items-center justify-center bg-gray-100 border border-gray-300 text-gray-500 text-xs font-medium">
                        {initials}
                      </div>
                    </td>
                    {/* Data columns from registry */}
                    {visibleColumns.map((col) =>
                      withResizedTd(col.renderTd(lead, columnCtx), columnWidths[col.key])
                    )}
                  </tr>
                );
              })
            )}
          </tbody>
          </table>
        </div>
        {/* Pagination Controls - Zunkireelabs style (inside white card) */}
        <div className="shrink-0 flex justify-between items-center px-3 py-2 border-t border-gray-100">
          <span className="text-xs text-gray-500">
            Showing {effectiveTotal === 0 ? 0 : startIndex + 1}-{endIndex} of {effectiveTotal}
          </span>
          <div className="flex items-center gap-4">
            {/* Per page dropdown */}
            <div className="flex items-center gap-2">
              <span className="text-xs text-gray-500">per page</span>
              <Select
                value={String(itemsPerPage)}
                onValueChange={(v) => {
                  setItemsPerPage(Number(v));
                  setCurrentPage(1);
                }}
              >
                <SelectTrigger className="h-7 w-16 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="10">10</SelectItem>
                  <SelectItem value="25">25</SelectItem>
                  <SelectItem value="50">50</SelectItem>
                  <SelectItem value="100">100</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {/* Page navigation */}
            <div className="flex items-center gap-1">
              <button
                disabled={currentPage <= 1}
                onClick={() => setCurrentPage((p) => p - 1)}
                className="p-1 rounded hover:bg-gray-100 text-gray-500 hover:text-gray-700 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
              >
                <CaretLeftIcon className="w-4 h-4" />
              </button>
              <span className="text-xs text-gray-600 px-2">
                Page {currentPage} of {totalPages || 1}
              </span>
              <button
                disabled={currentPage >= totalPages}
                onClick={() => setCurrentPage((p) => p + 1)}
                className="p-1 rounded hover:bg-gray-100 text-gray-500 hover:text-gray-700 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
              >
                <CaretRightIcon className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </div>
      </>
      )}
      </div>
      {/* End of Main Table Section */}

      {/* Lead Preview Panel. Education: the EDGEX-149 record preview floats over the table (no squeeze). Everyone else: today's side panel. */}
      <LeadPreviewSlot
        education={eduPreview}
        previewLead={previewLead}
        educationLead={shownPreviewLead}
        onClose={() => setPreviewLeadId(null)}
        stages={stages}
        memberMap={memberMap}
        memberNames={memberNames}
        renderEducation={(lead) => (
          <RecordPreview
            lead={lead}
            rowIndex={Math.max(previewRowIndex, 0)}
            rowCount={displayLeads.length}
            page={currentPage}
            pageSize={itemsPerPage}
            total={effectiveTotal}
            viewName={activeViewLabel}
            nextLeadId={previewRowIndex >= 0 ? displayLeads[previewRowIndex + 1]?.id ?? null : null}
            onNavigate={handlePreviewNavigate}
            onClose={() => setPreviewLeadId(null)}
            currentUserId={currentUserId}
            memberNames={memberNames}
            memberEmails={memberMap}
            branchMap={branchMap}
            formMap={formMap}
            stageLists={previewStageLists}
            stages={stages}
            canEditRows={canEditRows}
            canAssign={canAssignFromPreview}
            followUpStaleDays={followUpStaleDays ?? FALLBACK_FOLLOW_UP_STALE_DAYS}
            onStageChange={handlePreviewStageChange}
            onAssign={handlePreviewAssign}
            refreshToken={previewRefresh}
          />
        )}
      />

      {/* Mounted only while open: it holds the selected ids (up to 10,000) and a polling loop, so keep it off every table render. */}
      {hasOutreach && bulkEnrollOpen && (
        <BulkEnrollDialog
          open={bulkEnrollOpen}
          onOpenChange={setBulkEnrollOpen}
          source={{ mode: "selected", leadIds: Array.from(selectedIds) }}
          sourceLabel={`${selectedCount} selected lead${selectedCount !== 1 ? "s" : ""}`}
        />
      )}

      {/* Delete Confirmation Dialog */}
      <Dialog open={deleteDialogOpen} onOpenChange={setDeleteDialogOpen}>
        {/* EDGEX-145: destructive confirm layout (same as bulk Archive): red bin badge, named red primary with ↵,
            focus on the red button so Enter confirms. Delete logic and permission gates are unchanged. */}
        <DialogContent size="sm" showCloseButton={false}>
          <div className="flex items-start gap-3.5 px-1 pt-1">
            <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-ds-bad-soft text-ds-bad">
              <TrashIcon className="size-[18px]" />
            </span>
            <div className="min-w-0 flex-1">
              <DialogTitle className="text-[15px] font-semibold">
                Delete {selectedCount} lead{selectedCount !== 1 ? "s" : ""}?
              </DialogTitle>
              <DialogDescription className="mt-1 text-sm leading-[21px] text-ds-text">
                This can&apos;t be undone. The selected leads are permanently removed from your workspace.
              </DialogDescription>
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setDeleteDialogOpen(false)}
              disabled={isDeleting}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              autoFocus
              onClick={handleBulkDelete}
              disabled={isDeleting}
            >
              {isDeleting ? "Deleting…" : `Delete ${selectedCount} lead${selectedCount !== 1 ? "s" : ""}`}
              {!isDeleting && <DialogKeyHint>↵</DialogKeyHint>}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bulk Assign Dialog */}
      <Dialog open={assignDialogOpen} onOpenChange={(open) => {
        setAssignDialogOpen(open);
        if (!open) setAssignTargetIds(null);
        if (!open) { setAssignTo(""); setAssignBranchId(""); setAssignListId(""); }
      }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Assign {selectedCount} lead{selectedCount !== 1 ? "s" : ""}</DialogTitle>
            <DialogDescription>
              {assignBranchRequired
                ? "Select a branch, stage, and assignee."
                : "Select a team member to assign the selected leads to, or unassign them."}
            </DialogDescription>
          </DialogHeader>
          <div className="py-4 space-y-3">
            {assignBranchRequired && (
              <>
                <div className="space-y-1.5">
                  <p className="text-sm font-medium text-gray-700">Branch (required)</p>
                  <Select value={assignBranchId} onValueChange={setAssignBranchId}>
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="Select branch..." />
                    </SelectTrigger>
                    <SelectContent>
                      {assignDialogBranches.map((b) => (
                        <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <p className="text-sm font-medium text-gray-700">Stage (required)</p>
                  <Select value={assignListId} onValueChange={setAssignListId}>
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="Select stage..." />
                    </SelectTrigger>
                    <SelectContent>
                      {assignDialogPipelineLists.map((l) => (
                        <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </>
            )}
            <div className="space-y-1.5">
              {assignBranchRequired && (
                <p className="text-sm font-medium text-gray-700">Assigned to (required)</p>
              )}
              <Select value={assignTo} onValueChange={setAssignTo}>
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Select team member..." />
                </SelectTrigger>
                <SelectContent>
                  {!assignBranchRequired && (
                    <SelectItem value="unassign">
                      <span className="text-muted-foreground">Unassign (remove assignment)</span>
                    </SelectItem>
                  )}
                  {(assignBranchRequired ? assignDialogMembers : Array.from(new Map((assignableMembers ?? teamMembers.filter((m) => m.canEditLeads !== false)).map((m) => [m.user_id, m])).values()))
                    .map((member) => (
                      <SelectItem key={member.user_id} value={member.user_id}>
                        <div className="flex items-center gap-2">
                          <span>{member.name}</span>
                          <span className="text-xs text-muted-foreground">({memberMeta(member.user_id, member.role)})</span>
                        </div>
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
              {assignAutoListId && !assignBranchRequired && (
                <p className="mt-2 text-xs text-blue-600 font-medium">
                  → Will move to: {leadLists.find((l) => l.id === assignAutoListId)?.name}. Leads further along stay where they are.
                </p>
              )}
            </div>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setAssignDialogOpen(false);
                setAssignTo("");
                setAssignBranchId("");
                setAssignListId("");
              }}
              disabled={isAssigning}
            >
              Cancel
            </Button>
            <Button
              onClick={() => void handleBulkAssign()}
              disabled={
                isAssigning ||
                (assignBranchRequired ? (!assignBranchId || !assignListId || !assignTo) : !assignTo)
              }
            >
              {isAssigning ? "Assigning..." : assignTo === "unassign" ? "Unassign" : "Assign"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bulk Branch Share Dialog */}
      <Dialog open={branchAssignDialogOpen} onOpenChange={(open) => {
        setBranchAssignDialogOpen(open);
        if (!open) setAssignToBranch("");
      }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Share {selectedCount} lead{selectedCount !== 1 ? "s" : ""} to branch</DialogTitle>
            <DialogDescription>
              Add the selected leads to a branch (they stay in their current branches).
            </DialogDescription>
          </DialogHeader>
          <div className="py-4">
            <Select value={assignToBranch} onValueChange={setAssignToBranch}>
              <SelectTrigger className="w-full">
                <SelectValue placeholder="Select branch..." />
              </SelectTrigger>
              <SelectContent>
                {branches.map((b) => (
                  <SelectItem key={b.id} value={b.id}>
                    {b.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setBranchAssignDialogOpen(false);
                setAssignToBranch("");
              }}
              disabled={isAssigningBranch}
            >
              Cancel
            </Button>
            <Button
              onClick={handleBulkAssignBranch}
              disabled={isAssigningBranch || !assignToBranch}
            >
              {isAssigningBranch ? "Sharing…" : "Share"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Bulk Move to List Dialog */}
      {/* EDGEX-127: Move stage / Assign / Add tag — one command dialog, three configs. */}
      {(() => {
        const n = bulkPalette === "assign" && assignTargetIds ? assignTargetIds.length : selectedCount;
        const leadsWord = `${n.toLocaleString()} lead${n !== 1 ? "s" : ""}`;
        const close = () => { setBulkPalette(null); setAssignTargetIds(null); };
        const cap = (t: string) => (t ? t.charAt(0).toUpperCase() + t.slice(1) : t);
        const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase()).join("");

        // Move stage: same list rules as the old dialog (admins also see staging/archive lists).
        const visibleLists = isAdmin ? leadLists : leadLists.filter((l) => !l.is_staging && !l.is_archive);
        const selectedRows = localLeads.filter((l) => selectedIds.has(l.id));
        const allSelectedLoaded = selectedRows.length === selectedIds.size;
        const stageItems: CommandItem[] = visibleLists.map((l) => {
          const current = allSelectedLoaded && selectedRows.length > 0 && selectedRows.every((r) => r.list_id === l.id);
          return {
            id: l.id,
            label: l.name,
            sub: current ? "current stage" : undefined,
            disabled: current,
            group: l.is_archive ? "Archived" : l.is_staging ? "Staging" : "Pipeline",
            lead: <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: stageDotColor(l) }} />,
          };
        }).sort((a, b) => ["Pipeline", "Staging", "Archived"].indexOf(a.group!) - ["Pipeline", "Staging", "Archived"].indexOf(b.group!));

        // Assign: the same pool the old dialog offered (non-branch-required case), plus Unassign.
        const pool = Array.from(new Map((assignableMembers ?? teamMembers.filter((m) => m.canEditLeads !== false)).map((m) => [m.user_id, m])).values());
        const assignItems: CommandItem[] = [
          ...pool.map((m) => ({
            id: m.user_id,
            label: m.name,
            sub: cap(memberMeta(m.user_id, m.role)) || undefined,
            group: assignGroup(roleMap?.[m.user_id], m.role),
            lead: (
              <span aria-hidden className="grid size-[22px] shrink-0 place-items-center rounded-full bg-ds-hover text-[9px] font-semibold text-ds-muted">
                {initials(m.name)}
              </span>
            ),
          })),
          { id: "unassign", label: "Unassign", sub: "remove the assignment", group: "Other" },
        ].sort((a, b) => (a.group === "Other" ? 1 : b.group === "Other" ? -1 : a.group!.localeCompare(b.group!)));

        // Add tag: the scoped endpoint (with counts) when it answered, else the tags on the loaded rows.
        const fallbackTags = Array.from(new Set(["student", ...localLeads.flatMap((l) => l.tags ?? [])])).map((tag) => ({ tag, count: null as number | null }));
        const tagItems: CommandItem[] = (tagOptions ?? fallbackTags).map((t) => ({
          id: t.tag,
          label: t.tag,
          right: t.count != null ? t.count.toLocaleString() : undefined,
          group: `Add to ${leadsWord}`,
        }));

        return (
          <>
            <CommandDialog
              open={bulkPalette === "stage"}
              returnFocusTo='[data-bulk="stage"]'
              onClose={close}
              title={`Move ${leadsWord} to stage`}
              placeholder="Search stages…"
              items={stageItems}
              mode="single"
              busy={isMoveList}
              primaryLabel={(c) => (c[0] ? `Move to ${c[0].label}` : "Move")}
              onSubmit={async ([id]) => {
                // An archive target needs a reason: hand off to the full dialog, pre-targeted.
                if (leadLists.find((l) => l.id === id)?.is_archive) {
                  setMoveListId(id);
                  setMoveArchiveReason("");
                  setMoveAssignTo("keep");
                  setIsGraduateMove(false);
                  setMoveListDialogOpen(true);
                  return true;
                }
                return handleBulkMove(id);
              }}
            />
            <CommandDialog
              open={bulkPalette === "assign"}
              returnFocusTo='[data-bulk="assign"]'
              onClose={close}
              title={`Assign ${leadsWord}`}
              placeholder="Find someone…"
              items={assignItems}
              mode="single"
              busy={isAssigning}
              primaryLabel={(c) => (c[0] ? (c[0].id === "unassign" ? "Unassign" : `Assign to ${c[0].label}`) : "Assign")}
              onSubmit={([id]) => handleBulkAssign(id)}
            />
            <CommandDialog
              open={bulkPalette === "tag"}
              returnFocusTo='[data-bulk="tag"]'
              onClose={close}
              title={`Add tag to ${leadsWord}`}
              placeholder="Search or create a tag…"
              items={tagItems}
              mode="multi"
              busy={tagBusy}
              create={{ normalise: normaliseLeadTag, label: (t) => `Create tag “${t}”` }}
              primaryLabel={(c) => (c.length ? `Add ${c.length} tag${c.length !== 1 ? "s" : ""}` : "Add tags")}
              onSubmit={async (tags) => {
                setTagBusy(true);
                try {
                  return await handleBulkAddTags(tags);
                } finally {
                  setTagBusy(false);
                }
              }}
            />
          </>
        );
      })()}

      <Dialog open={moveListDialogOpen} onOpenChange={(open) => {
        setMoveListDialogOpen(open);
        if (!open) { setMoveListId(""); setMoveArchiveReason(""); setMoveAssignTo("keep"); setIsGraduateMove(false); }
      }}>
        {/* EDGEX-145: a plain bulk Archive (pre-targeted to the archive list, not the staging cockpit) is a destructive
            confirm: no header bar, red bin badge, the reason picker, and a red primary that names the action. */}
        <DialogContent size={moveTargetIsArchive && !isGraduateMove && !routesInOneStep ? "sm" : "md"} showCloseButton={!(moveTargetIsArchive && !isGraduateMove && !routesInOneStep)}>
          {moveTargetIsArchive && !isGraduateMove && !routesInOneStep ? (
            <div className="flex items-start gap-3.5 px-1 pt-1">
              <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-full bg-ds-bad-soft text-ds-bad">
                <TrashIcon className="size-[18px]" />
              </span>
              <div className="min-w-0 flex-1">
                <DialogTitle className="text-[15px] font-semibold">
                  {`Archive ${selectedCount} lead${selectedCount !== 1 ? "s" : ""}?`}
                </DialogTitle>
                <DialogDescription className="mt-1 text-sm leading-[21px] text-ds-text">
                  They leave every stage and list. You can bring them back from <b className="font-medium text-ds-ink">Archive</b> at any time.
                </DialogDescription>
              </div>
            </div>
          ) : (
          <DialogHeader>
            <DialogTitle>
              {isGraduateMove
                ? `Graduate ${selectedCount} lead${selectedCount !== 1 ? "s" : ""} to Sales Leads`
                : moveTargetIsArchive
                ? `Archive ${selectedCount} lead${selectedCount !== 1 ? "s" : ""}`
                : `Move ${selectedCount} lead${selectedCount !== 1 ? "s" : ""} to stage`}
            </DialogTitle>
            <DialogDescription>
              {isGraduateMove
                ? `These leads leave Lead Processing and land in Sales Leads / ${graduateTargetList?.name ?? "New Prospect"}.`
                : "Select a target stage. Leads will be moved out of their current stage."}
            </DialogDescription>
          </DialogHeader>
          )}
          <div className="space-y-3">
            {!(moveTargetIsArchive && !isGraduateMove && !routesInOneStep) && (
            <Select value={moveListId} onValueChange={(v) => { setMoveListId(v); setMoveArchiveReason(""); }} disabled={isGraduateMove}>
              <SelectTrigger className="w-full">
                <SelectValue placeholder={industryId === "education_consultancy" ? "Select stage..." : "Select list..."} />
              </SelectTrigger>
              <SelectContent>
                {(() => {
                  const visibleLists = isAdmin ? leadLists : leadLists.filter((l) => !l.is_staging && !l.is_archive);
                  const pipeline = visibleLists.filter((l) => !l.is_staging && !l.is_archive);
                  const staging  = visibleLists.filter((l) => l.is_staging);
                  const archived = visibleLists.filter((l) => l.is_archive);
                  return (
                    <>
                      {pipeline.length > 0 && (
                        <SelectGroup>
                          <SelectLabel>Pipeline</SelectLabel>
                          {pipeline.map((l) => (
                            <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>
                          ))}
                        </SelectGroup>
                      )}
                      {staging.length > 0 && (
                        <SelectGroup>
                          <SelectLabel>Staging</SelectLabel>
                          {staging.map((l) => (
                            <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>
                          ))}
                        </SelectGroup>
                      )}
                      {archived.length > 0 && (
                        <SelectGroup>
                          <SelectLabel>Archived</SelectLabel>
                          {archived.map((l) => (
                            <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>
                          ))}
                        </SelectGroup>
                      )}
                    </>
                  );
                })()}
              </SelectContent>
            </Select>
            )}
            {moveTargetIsArchive && (
              <div className="space-y-1.5">
                <p className="text-[13px] font-medium text-ds-muted">Archive reason</p>
                <SearchableSelect
                  options={ARCHIVE_REASONS.map((r) => ({ value: r, label: r }))}
                  value={moveArchiveReason}
                  onValueChange={(v) => {
                    setMoveArchiveReason(v);
                    // plain archive confirm: hand focus to the red button so Enter (the hint) confirms
                    if (!isGraduateMove && !routesInOneStep) setTimeout(() => document.getElementById("bulk-archive-confirm")?.focus(), 60);
                  }}
                  placeholder="Select reason…"
                  searchPlaceholder="Search reasons…"
                />
              </div>
            )}
            {(routesInOneStep || isGraduateMove) && (
              <>
                {routesInOneStep && selectionAssignmentHint && (
                  <p className="text-xs text-muted-foreground">{selectionAssignmentHint}</p>
                )}
                <div className="space-y-1.5">
                  <p className="text-sm font-medium text-gray-700">Assign to (optional)</p>
                  <Select
                    value={moveAssignTo}
                    onValueChange={(v) => {
                      setMoveAssignTo(v);
                      if (v !== "keep" && v !== "unassign" && positionSlugMap) {
                        const posSlug = positionSlugMap[v] ?? null;
                        const listSlug = posSlug ? (POSITION_ROUTE_MAP[posSlug] ?? null) : null;
                        const autoList = listSlug ? leadLists.find((l) => l.slug === listSlug) : null;
                        if (autoList) setMoveListId(autoList.id);
                      }
                    }}
                  >
                    <SelectTrigger className="w-full">
                      <SelectValue placeholder="Keep current assignee" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="keep">
                        <span className="text-muted-foreground">Keep current assignee</span>
                      </SelectItem>
                      <SelectItem value="unassign">
                        <span className="text-muted-foreground">Unassign</span>
                      </SelectItem>
                      {Array.from(new Map((assignableMembers ?? teamMembers.filter((m) => m.canEditLeads !== false)).map((m) => [m.user_id, m])).values())
                        .map((member) => (
                          <SelectItem key={member.user_id} value={member.user_id}>
                            <div className="flex items-center gap-2">
                              <span>{member.name}</span>
                              <span className="text-xs text-muted-foreground">({memberMeta(member.user_id, member.role)})</span>
                            </div>
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                </div>
              </>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => { setMoveListDialogOpen(false); setMoveListId(""); setMoveArchiveReason(""); setMoveAssignTo("keep"); setIsGraduateMove(false); }}
              disabled={isMoveList}
            >
              Cancel
            </Button>
            <Button
              onClick={() => void handleBulkMove()}
              disabled={isMoveList || !moveListId || (moveTargetIsArchive && !moveArchiveReason)}
              id="bulk-archive-confirm"
              variant={moveTargetIsArchive && !isGraduateMove && !routesInOneStep ? "destructive" : "default"}
            >
              {isMoveList
                ? (isGraduateMove ? "Graduating…" : moveTargetIsArchive ? "Archiving…" : "Moving…")
                : (isGraduateMove ? "Graduate" : moveTargetIsArchive ? (routesInOneStep ? "Archive" : `Archive ${selectedCount} lead${selectedCount !== 1 ? "s" : ""}`) : "Move")}
              {!isMoveList && moveTargetIsArchive && !isGraduateMove && !routesInOneStep && <DialogKeyHint>↵</DialogKeyHint>}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Restore from Archive Dialog — Stage + Status are required before an archived
          lead is allowed back into the pipeline (RESTORE-FROM-ARCHIVE-BRIEF). */}
      <Dialog open={restoreDialogOpen} onOpenChange={(open) => {
        setRestoreDialogOpen(open);
        if (!open) {
          setRestoreIds([]);
          setRestoreMode("new");
          setRestoreOriginListId(null);
          setRestoreOriginStageId(null);
          setRestoreListId("");
          setRestoreStageId("");
          setRestoreAssignTo("keep");
        }
      }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Restore {restoreIds.length} lead{restoreIds.length !== 1 ? "s" : ""}</DialogTitle>
            <DialogDescription>
              Choose where this lead lands. It leaves Archived only after a Stage and Status are picked.
            </DialogDescription>
          </DialogHeader>
          <div className="py-4 space-y-3">
            {restoreOriginListId && restoreOriginStageId && (
              <label
                className={`flex items-start gap-2 rounded-md border p-3 cursor-pointer ${
                  restoreMode === "previous" ? "border-primary bg-primary/5" : "border-gray-200"
                }`}
              >
                <input
                  type="radio"
                  name="restoreMode"
                  className="mt-1"
                  checked={restoreMode === "previous"}
                  onChange={() => setRestoreMode("previous")}
                />
                <div className="space-y-0.5">
                  <p className="text-sm font-medium text-gray-900">Restore to previous stage & status</p>
                  <p className="text-sm text-gray-600">
                    {leadLists.find((l) => l.id === restoreOriginListId)?.name ?? "Unknown stage"}
                    {" → "}
                    {stages.find((s) => s.id === restoreOriginStageId)?.name ?? "Unknown status"}
                    {restoreAssignedToDisplay && <> · {restoreAssignedToDisplay}</>}
                  </p>
                </div>
              </label>
            )}
            <label
              className={`flex items-start gap-2 rounded-md border p-3 cursor-pointer ${
                restoreMode === "new" ? "border-primary bg-primary/5" : "border-gray-200"
              }`}
            >
              <input
                type="radio"
                name="restoreMode"
                className="mt-1"
                checked={restoreMode === "new"}
                onChange={() => setRestoreMode("new")}
              />
              <div className="flex-1 space-y-2">
                <p className="text-sm font-medium text-gray-900">Select new stage & status</p>
                {restoreMode === "new" && (
                  <div className="space-y-3">
                    <div className="space-y-1.5">
                      <p className="text-sm font-medium text-gray-700">Stage</p>
                      <Select
                        value={restoreListId}
                        onValueChange={(v) => { setRestoreListId(v); setRestoreStageId(""); }}
                      >
                        <SelectTrigger className="w-full">
                          <SelectValue placeholder="Select stage..." />
                        </SelectTrigger>
                        <SelectContent>
                          {/* Core funnel stages only, every role — restore is not a management
                              action like Move-to-list, so Staging/Archive/Delete never belong
                              here even for admins. */}
                          {leadLists
                            .filter((l) => !l.is_staging && !l.is_archive && l.slug !== "delete" && l.pipeline_id)
                            .map((l) => (
                              <SelectItem key={l.id} value={l.id}>{l.name}</SelectItem>
                            ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1.5">
                      <p className="text-sm font-medium text-gray-700">Status</p>
                      <Select
                        value={restoreStageId}
                        onValueChange={setRestoreStageId}
                        disabled={!restoreListId || restoreStageOptions.length === 0}
                      >
                        <SelectTrigger className="w-full">
                          <SelectValue placeholder={restoreListId ? "Select status..." : "Pick a stage first"} />
                        </SelectTrigger>
                        <SelectContent>
                          {restoreStageOptions.map((s) => (
                            <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="space-y-1.5">
                      <p className="text-sm font-medium text-gray-700">Assign to (optional)</p>
                      <Select value={restoreAssignTo} onValueChange={setRestoreAssignTo}>
                        <SelectTrigger className="w-full">
                          <SelectValue placeholder="Keep current assignee" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="keep">
                            <span className="text-muted-foreground">Keep current assignee</span>
                          </SelectItem>
                          <SelectItem value="unassign">
                            <span className="text-muted-foreground">Unassign</span>
                          </SelectItem>
                          {Array.from(new Map((assignableMembers ?? teamMembers.filter((m) => m.canEditLeads !== false)).map((m) => [m.user_id, m])).values())
                            .map((member) => (
                              <SelectItem key={member.user_id} value={member.user_id}>
                                <div className="flex items-center gap-2">
                                  <span>{member.name}</span>
                                  <span className="text-xs text-muted-foreground">({memberMeta(member.user_id, member.role)})</span>
                                </div>
                              </SelectItem>
                            ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                )}
              </div>
            </label>
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setRestoreDialogOpen(false);
                setRestoreIds([]);
                setRestoreMode("new");
                setRestoreOriginListId(null);
                setRestoreOriginStageId(null);
                setRestoreListId("");
                setRestoreStageId("");
                setRestoreAssignTo("keep");
              }}
              disabled={isRestoring}
            >
              Cancel
            </Button>
            <Button
              onClick={handleRestoreConfirm}
              disabled={
                isRestoring ||
                (restoreMode === "previous"
                  ? !restoreOriginListId || !restoreOriginStageId
                  : !restoreListId || !restoreStageId)
              }
            >
              {isRestoring ? "Restoring…" : "Restore"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Merge Dialog — shown when exactly 2 leads are selected */}
      {isAdmin && !isStagingView && mergeDialogOpen && selectedCount === 2 && (() => {
        const [idA, idB] = Array.from(selectedIds);
        const leadA = localLeads.find((l) => l.id === idA);
        const leadB = localLeads.find((l) => l.id === idB);
        if (!leadA || !leadB) return null;
        return (
          <MergeDialog
            leadA={leadA}
            leadB={leadB}
            open={mergeDialogOpen}
            onOpenChange={setMergeDialogOpen}
            onMerged={() => {
              setSelectedIds(new Set());
              setMergeDialogOpen(false);
              reloadCurrentView(); // EDGEX-146: MergeDialog calls router.refresh() itself
            }}
          />
        );
      })()}

      {/* Add lead Sheet */}
      {canCreateLead && tenantId && (
        <AddLeadSheet
          open={addLeadOpen}
          onOpenChange={setAddLeadOpen}
          tenantId={tenantId}
          stages={stages}
          leadLists={leadLists}
          teamMembers={assignableMembers ?? teamMembers}
          entities={entities}
          entityLabel={entityLabel}
          role={role}
          currentUserId={currentUserId}
          industryId={industryId}
          branches={branches}
          selectedBranchId={selectedBranchId}
          userBranchId={userBranchId}
          currentUserPositionSlug={currentUserPositionSlug}
          defaultListId={defaultListId}
          lockedList={lockedList}
        />
      )}

      {/* Column Manager Dialog */}
      <ColumnManagerDialog
        open={columnDialogOpen}
        onOpenChange={setColumnDialogOpen}
        allColumns={allColumns}
        currentMiddleKeys={visibleKeys}
        defaultMiddleKeys={defaultMiddleKeys}
        onApply={handleColumnApply}
        onReset={handleColumnReset}
      />
    </div>
  );
}
