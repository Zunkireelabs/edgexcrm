import { NextRequest, NextResponse } from "next/server";
import { contactsScope } from "@/lib/leads/contacts-scope";
import { cookies } from "next/headers";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { normalizePhoneForStorage } from "@/lib/phone-utils";
import { getBranchIds, getChecklistCounts, getTaskCounts } from "@/lib/supabase/queries";
import { authenticateRequest, getClientIp } from "@/lib/api/auth";
import { resolveTenantTz } from "@/lib/filters/tenant-tz";
import { canOpenNamedList, isNewLeadsStage, masterViewExcludeIds } from "@/lib/leads/master-exclusion";
import { leadQueryScope, canSeeNav, canAccessList, isSharedPoolList, resolveEffectiveBranch } from "@/lib/api/permissions";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import {
  apiError,
  apiSuccess,
  apiPaginated,
  apiValidationError,
  apiUnauthorized,
  apiForbidden,
  apiNotFound,
  apiRateLimited,
  apiServiceUnavailable,
} from "@/lib/api/response";
import { validate, required, isUUID, optionalMaxLength, isIn, isEmail, isPhoneForCountry } from "@/lib/api/validation";
import { PROSPECT_INDUSTRY_VALUES } from "@/industries/it-agency/leads/prospect-industries";
import { SALUTATION_VALUES } from "@/industries/it-agency/leads/salutations";
import { createAuditLog, emitEvent } from "@/lib/api/audit";
import { checkRateLimit, FORM_SUBMIT_LIMIT } from "@/lib/api/rate-limit";
import { requestSmartAssignment } from "@/industries/education-consultancy/features/home/server/assignment/request";
import { createRequestLogger } from "@/lib/logger";
import {
  upsertThreadNotification,
  getTenantAdminRecipients,
  NotificationTypes,
} from "@/lib/notifications";
import type { Lead, FormStep, FormConfig, TenantConfig } from "@/types/database";
import { resolveThresholds } from "@/industries/education-consultancy/features/team-performance/lib/thresholds";
import { validateSubmissionAgainstForm, buildSchemaValidationValues } from "@/lib/leads/form-validation";
import { branchMemberIds, syncOriginMembership } from "@/lib/leads/branch-membership";
import { POSITION_ROUTE_MAP } from "@/industries/education-consultancy/features/new-leads-triage/position-routing";
import { addLeadCollaborator } from "@/lib/leads/collaborators";
import { visibleLeadsBase } from "@/lib/leads/visibility-query";
import { splitCollaboratorAnyOf, splitCollaboratorNoneOf } from "@/lib/filters/collaborator-split";
import { getSourceFacet, getDestinationFacet, getCollaboratorFacet, getListFacet } from "@/lib/leads/aggregates";
import { countFacetOptions, type FacetOption } from "@/lib/leads/facet-counts";
import { isLeadSuggestField, LEAD_SUGGEST_FIELDS, rankSuggestValues, SUGGEST_PAGE_SIZE, SUGGEST_SAMPLE_SIZE } from "@/lib/leads/value-suggestions";
import { DEFAULT_SOURCE_OPTIONS } from "@/lib/leads/source-options";
import { normalizeLegacySource } from "@/lib/leads/source-mapping";

// EDGEX-204: most candidate values counted per Source facet (one head:true count each, 6 at a time).
const MAX_SOURCE_FACET_CANDIDATES = 60;
import { treeForFacetOption, treeWithCondition } from "@/lib/filters/facet-tree";
import { compileFilter, planFilter } from "@/lib/filters/compile";
import { decodeFilterTree, FILTER_PARAM } from "@/lib/filters/serialize";
import { legacyLeadsParamsToTree } from "@/lib/filters/legacy-leads-params";
import { leadFields } from "@/lib/filters/registry";
import { treeToAggregateParams, type LeadAggregateFilterParams } from "@/lib/filters/tree-to-aggregate-params";
import type { CompileCtx, FilterTree, ResolvedPermissions as FilterResolvedPermissions } from "@/lib/filters/types";
import {
  normalizeEmail,
  normalizePhone,
  resolveLeadIdentity,
  applyCanonicalUpdate,
  recordSubmission,
  recordDuplicateSuggestions,
  resolveFormName,
  emitSubmissionAudit,
  touchLastActivity,
} from "@/lib/leads/dedup";
import { pickDefaultListForStaff, type DefaultListCandidate } from "@/lib/leads/default-list";
import { resolveSubmissionAttribution } from "@/lib/leads/submission-attribution";
import { resolveLeadPipelineAndStage } from "@/lib/leads/pipeline-resolution";
import { resolveLeadBranch, creationBranchForAssignee } from "@/lib/leads/branch-resolution";
import { getPipelineLandingStage } from "@/lib/leads/pipeline-stage";
import { hiddenValueErrors } from "@/lib/inbox/hidden-values";
import { refusedOutsideKey } from "@/lib/leads/server-keys";
import { isAssigneePermittedForStage } from "@/industries/education-consultancy/lead-assignment-by-stage";
import { processEmailForwardRules } from "@/lib/email/email-forward";
import { dispatchNotificationEmail, newLeadEvent } from "@/lib/email/notify";
import { buildLeadAnswerRows } from "@/lib/email/notify/events/new-lead-answers";
import { resolveCity } from "@/lib/leads/submission-normalize";
import { processFormAutoresponder } from "@/lib/email/form-autoresponder";
import { processFormSmsAutoresponder } from "@/lib/sms/form-autoresponder";
import { assignDisplayIds } from "@/lib/leads/assign-display-ids";
import { coerceAcademicPayload, hasProspectQualification, canBypassProspectQualification } from "@/lib/leads/prospect-qualification";
import { normalizeFieldOfStudy, normalizeDegreeLevel } from "@/lib/leads/destination-normalize";
import { canonicalizeDestinationsForTenant } from "@/lib/leads/destination-catalog";
import { onLeadsEnteredStageSafe } from "@/industries/_shared/features/outreach/lib/stage-auto-enroll";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

// List-view column projection — every Lead column the table can render, EXCEPT
// file_urls (a JSONB blob the table never reads — the dominant remaining cost in
// the old `select("*")` payload). custom_fields IS included: the table reads it
// live at render time (leads-table.tsx `cf:` columns) and the column picker's
// "available custom fields" list is derived from whatever page is loaded — SSR
// page 1 already has it, so an API page without it would blank out/vanish custom
// columns on every page past 1. At pageSize<=100 the per-page JSONB cost is
// negligible; the 34MB figure was a 16,898-row artifact of loading everything at
// once, not of this one column. The single-lead detail path (GET
// /api/v1/leads/[id]) keeps `select("*")`; only this list endpoint narrows.
// A SINGLE string-literal token (backslash line continuation, not `+` concatenation
// or array.join()) — supabase-js's select() type inference parses the literal type of
// its argument to build the result row type; `+`/`.join()` both widen to plain
// `string`, which collapses that inference to `GenericStringError` under tsc.
const LEADS_LIST_COLUMNS = "id,tenant_id,pipeline_id,session_id,step,is_final,status,\
first_name,last_name,email,phone,city,country,\
stage_id,assigned_to,entity_id,\
intake_source,intake_medium,intake_campaign,ref_code,form_source,\
preferred_contact_method,tags,lead_type,display_id,account_id,\
form_config_id,deleted_at,converted_at,converted_contact_id,idempotency_key,\
ai_score,ai_priority,ai_score_updated_at,\
normalized_email,merged_into,\
company_name,designation,prospect_industry,owner_id,salutation,company_email,\
branch_id,list_id,destinations,field_of_study,degree_level,intake_term,\
nationality,intake_account,custom_fields,\
pre_app_fee_status,pre_app_fee_amount,pre_app_fee_notes,\
see_gpa,see_institution,see_passed_year,\
plus_two_gpa,plus_two_institution,plus_two_passed_year,\
bachelor_gpa,bachelor_institution,bachelor_passed_year,\
masters_gpa,masters_institution,masters_passed_year,\
ielts_score,pte_score,toefl_score,sat_score,gre_gmat_score,\
archive_reason,archived_by,archived_at,archived_from_list_id,archived_from_status,\
last_activity_at,stage_changed_at,created_at,updated_at,\
last_touched_at,callback_due_at";

// Sort allow-list — never interpolate a client-supplied column name into the query.
// Folded into the lead field registry's FieldDef.sortColumns (src/lib/filters/registry/leads.ts)
// as of the advanced-filters Phase 2 rewrite — see the sort-key resolution below. Only
// "created_at" is covered by an index (idx_leads_tenant_created_active); the others
// page-table already offered client-side and are kept for parity, at the cost of an
// in-memory sort node over the tenant's active row set (bounded by tenant size, not
// full-table — see PR report for measured cost).

// Only UUID-shaped tokens are ever interpolated into a raw `.or()` filter string
// (the `assignees` filter below) — anything else is dropped rather than trusted.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function withCors(response: NextResponse): NextResponse {
  for (const [key, value] of Object.entries(CORS_HEADERS)) {
    response.headers.set(key, value);
  }
  return response;
}

// CORS preflight
export function OPTIONS() {
  return new NextResponse(null, { status: 200, headers: CORS_HEADERS });
}

export async function GET(request: NextRequest) {
  const requestId = crypto.randomUUID();
  const log = createRequestLogger({
    requestId,
    method: "GET",
    path: "/api/v1/leads",
  });

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  const searchParams = request.nextUrl.searchParams;
  // EDGEX-332: ?contacts=1 is the Contacts page: only "other" people, by its own branch rule, never the lead scope.
  const wantsContacts = searchParams.get("contacts") === "1";
  if (!canSeeNav(auth.permissions, wantsContacts ? "/contacts" : "/leads")) return apiForbidden();
  const contacts = wantsContacts && getFeatureAccess(auth.industryId, FEATURES.CONTACTS)
    ? contactsScope(auth.permissions.baseTier, auth.branchId)
    : null;
  if (wantsContacts && !contacts) return apiForbidden();

  log.info({ tenantId: auth.tenantId }, "Fetching leads");

  const page = Math.max(1, parseInt(searchParams.get("page") || "1", 10));
  const pageSize = Math.min(
    100,
    Math.max(1, parseInt(searchParams.get("pageSize") || "20", 10))
  );
  const status = searchParams.get("status");
  const search = searchParams.get("search");
  // Admin-only "filter by this person" scope param — a raw non-UUID value here
  // used to reach .eq("assigned_to", ...) against leads.assigned_to (a real
  // uuid column) unchecked, throwing a Postgres 22P02 and 503ing the whole
  // list. Same UUID_RE guard `stageFilter` below already uses; a malformed
  // value is dropped (no scope filter applied) rather than sent to Postgres.
  const assignedToRaw = searchParams.get("assigned_to");
  let assignedTo = assignedToRaw && UUID_RE.test(assignedToRaw) ? assignedToRaw : null;
  const includeConverted = wantsContacts || searchParams.get("include_converted") === "1";
  const listSlug = searchParams.get("list");
  const funnelKey = searchParams.get("funnel");
  // Count is exact but costly (measured 432ms on prod's 16,898-row Admizz tenant — a
  // seq scan forced by the tags filter). Callers fetch it once per filter-set change
  // (page=1, or any filter/search/sort edit) and reuse the total client-side while
  // paging within that same filter set; count=0 skips the recompute.
  const wantCount = searchParams.get("count") !== "0";

  // Toolbar secondary filters (form/counselor/collaborators/source/tag/created/
  // prospect industry) — raw values are still read here because the facets=source
  // branch further below (legacy path only — see the ?f= check there) recomputes
  // counts from these exact params, mirroring getSourceFacet's existing contract.
  // The actual PAGE query no longer applies these directly: they (or an equivalent
  // ?f= tree) are compiled once via compileFilter() below (ADVANCED-FILTERS-BRIEF
  // Phase 2) — see filterTree/filterPlan.
  const formFilter = searchParams.get("form");
  // Pipeline-board column identity (KANBAN-PAGINATION-BRIEF Phase 1 / stage filter) — a
  // pipeline column is a stage_id, unlike the list-Kanban's (list,status) columns. Only
  // a UUID-shaped value is ever applied; anything else is dropped silently (same
  // never-interpolate-untrusted-input posture as `assignees`/`collaborators` above,
  // though this one goes through .eq(), never a raw string). This is SCOPE, not a
  // toolbar filter — it never enters the filter tree.
  const stageFilterRaw = searchParams.get("stage");
  const stageFilter = stageFilterRaw && UUID_RE.test(stageFilterRaw) ? stageFilterRaw : null;
  // Board-level pipeline scope (classic Kanban's facets have no single stage to name) —
  // SCOPE like `stage`, UUID-guarded the same way, never part of the filter tree.
  const pipelineScopeRaw = searchParams.get("pipeline");
  const pipelineScope = pipelineScopeRaw && UUID_RE.test(pipelineScopeRaw) ? pipelineScopeRaw : null;
  const tagFilter = searchParams.get("tag");
  const createdFilter = searchParams.get("created"); // today | week | month
  const industryFilter = searchParams.get("industry"); // prospect_industry value, or "__none__"
  // NOTE: no `sourceFilter` variable here — the facets=source branch below computes
  // source's OWN facet, so it (like the pre-Phase-2 code) never needs source's value
  // for anything other than building the filter tree, which legacyLeadsParamsToTree
  // reads directly off searchParams itself.
  const assigneesTokens = (searchParams.get("assignees") || "")
    .split(",").map((s) => s.trim()).filter(Boolean);
  // Collaborator filter is user ids only (never leaked into a raw string — see below),
  // so no UUID validation needed for injection-safety; malformed ids just match nothing.
  const collaboratorIds = (searchParams.get("collaborators") || "")
    .split(",").map((s) => s.trim()).filter(Boolean);

  // ADVANCED-FILTERS-BRIEF Phase 2: build the filter tree from ?f= if present,
  // else from the legacy toolbar params above — both compile through the SAME
  // compileFilter() call further below, which is the whole point (the existing
  // route.test.ts suite is a full-fidelity regression harness for the compiler
  // against real production semantics precisely because the legacy path routes
  // through it too). `tz` is the tenant's own timezone (EDGEX-114): a date filter's day
  // starts and ends at the tenant's midnight, not UTC's.
  // "Follow-up needed"'s cutoff is the same tenant-configurable threshold the Team &
  // Lead Performance dashboard's Pipeline widget already reads (resolveThresholds()) —
  // one threshold, one meaning, never a second config key for the same concept. Only
  // fetched for education_consultancy (the only industry the field is offered to —
  // see its `industries` allow-list in registry/leads.ts) so other tenants' list
  // requests don't pay for a query they'll never use.
  let followUpStaleDays: number | undefined;
  if (auth.industryId === "education_consultancy") {
    const cfgClient = await createServiceClient();
    const { data: tenantRow } = await cfgClient.from("tenants").select("config").eq("id", auth.tenantId).single();
    followUpStaleDays = resolveThresholds((tenantRow?.config ?? null) as TenantConfig | null).followUpStaleDays;
  }

  // EDGEX-114: date filters count days in the TENANT's timezone, never UTC. A failed read falls back to the default, never breaks the list.
  let tenantTz = resolveTenantTz(null);
  try {
    const tzClient = await createServiceClient();
    const { data: tzRow } = await tzClient.from("tenants").select("timezone").eq("id", auth.tenantId).maybeSingle();
    tenantTz = resolveTenantTz((tzRow as { timezone?: string | null } | null)?.timezone);
  } catch {
    /* default tz */
  }
  const compileCtx: CompileCtx = {
    tz: tenantTz,
    now: new Date(),
    industryId: auth.industryId,
    // src/lib/filters/types.ts deliberately does not import the real ResolvedPermissions
    // (zero-imports-from-the-rest-of-the-app invariant — see its own doc comment); this
    // structural cast is the seam. No field on it is currently read by any FieldDef's
    // visibleTo in this registry, so this is a type-level bridge only, not a behavior gap.
    permissions: auth.permissions as unknown as FilterResolvedPermissions,
    followUpStaleDays,
  };
  const filterRegistry = leadFields(compileCtx);

  const rawFilterParam = searchParams.get(FILTER_PARAM);
  let filterTree: FilterTree;
  if (rawFilterParam !== null) {
    const decoded = decodeFilterTree(rawFilterParam);
    if (!decoded.ok) return apiValidationError(decoded.errors);
    filterTree = decoded.tree;
  } else {
    filterTree = legacyLeadsParamsToTree(searchParams);
  }

  // Collaborators "is none of" (migration 282) cannot be compiled as an embedded filter at all, so it is lifted out of
  // the tree here — BEFORE planFilter, which (correctly) rejects it on a relation field — and applied in SQL for every
  // role. When nothing is lifted, `noneSplit.rest === filterTree` and everything below behaves exactly as before.
  // Shapes it can't lift (OR trees, two of them, a bad uuid, …) stay in the tree, so planFilter still 422s them.
  // NOTE: `filterTree` (the FULL tree) is still what the facet/aggregate code below reads — treeToAggregateParams
  // rejects an exclusion, so aggregate-backed facets return "no number" rather than a wrong one.
  const noneSplit = splitCollaboratorNoneOf(filterTree);
  const collaboratorExclusion = noneSplit.excludeIds
    ? { excludeIds: noneSplit.excludeIds, includeIds: noneSplit.includeIds }
    : null;
  const filterPlan = planFilter(noneSplit.rest, filterRegistry, compileCtx);
  if (!filterPlan.ok) return apiValidationError(filterPlan.errors);

  // The toolbar search box rides alongside ?f= (leads-table.tsx sends both), but with ?f= the tree above comes
  // from the URL alone, so a typed search used to be silently dropped (client report, Admizz 2026-11-05: "search
  // doesn't work when filters are on"). Apply it as its OWN condition on top of the tree — never folded into the
  // tree: the tree can be an OR group or already at max depth, and a `contains` search is deliberately not
  // expressible to lead_aggregates() (see treeToAggregateParams). Without ?f= the legacy tree already carries
  // the search (legacyLeadsParamsToTree), so this stays null there and it is never applied twice.
  const fModeSearch = rawFilterParam !== null ? (search ?? "").trim() : "";
  // EDGEX-288: the Leads Board sends `status=<column>` next to ?f= for every column; with ?f= the tree comes from the
  // URL alone, so every column showed the same leads. Same treatment as the search: its own AND condition.
  const fModeStatus = rawFilterParam !== null && status && status !== "all" ? status : null;
  const fModeExtraConditions = [
    ...(fModeSearch ? [{ id: "legacy:search", field: "search", op: "contains" as const, value: fModeSearch }] : []),
    ...(fModeStatus ? [{ id: "legacy:status", field: "status", op: "is" as const, value: fModeStatus }] : []),
  ];
  const fModeSearchTree: FilterTree | null = fModeExtraConditions.length
    ? { conjunction: "and", conditions: fModeExtraConditions }
    : null;

  // Sort — allow-listed against the field registry's sortColumns (folded in from
  // the former standalone SORT_COLUMNS map), never interpolated. id is always the
  // final tiebreaker so a paginated sort never reshuffles rows between pages.
  const sortKey = searchParams.get("sort") || "created_at";
  const sortField = filterRegistry[sortKey];
  const sortColumns = sortField?.sortable ? sortField.sortColumns : undefined;
  if (!sortColumns) {
    return apiValidationError({ sort: [`Unknown sort key "${sortKey}"`] });
  }
  const orderParam = searchParams.get("order");
  if (orderParam !== null && orderParam !== "asc" && orderParam !== "desc") {
    return apiValidationError({ order: ['order must be "asc" or "desc"'] });
  }
  const sortAscending = orderParam === "asc";

  const supabase = await createServiceClient();
  const userClient = await createClient(); // RLS-context client — leads_visible_to_user() needs a real auth.uid()
  const isAdminOrOwner = auth.role === "owner" || auth.role === "admin";

  // Resolve ?list=slug / ?funnel=key for lead-lists feature. Mirrors the page's own
  // resolution (src/app/(main)/(dashboard)/leads/page.tsx) exactly, including the
  // "delete" slug's special recycle-bin meaning and the is_staging admin/owner gate —
  // this endpoint must reach the identical row set the page would render for the
  // same URL, not a parallel/divergent implementation.
  let resolvedListId: string | null = null;
  let funnelListIds: string[] = [];
  let excludeListIds: string[] = [];
  let onlyDeleted = false;
  if (!contacts && getFeatureAccess(auth.industryId, FEATURES.LEAD_LISTS)) {
    const { data: lists } = await supabase
      .from("lead_lists")
      .select("id, slug, is_archive, is_staging, funnel_key, access")
      .eq("tenant_id", auth.tenantId);

    if (lists) {
      // Master view (no list/funnel) excludes both archive AND staging lists — the
      // page's `excludeIds` (page.tsx) filters on `is_archive || is_staging`; the old
      // version of this route only excluded is_archive, a real parity gap.
      // An explicit `stage is_any_of` filter lifts the hide for the lists it names, admin/owner only (staging is admin-only) and within `access`.
      excludeListIds = masterViewExcludeIds(lists, filterTree, (id) => {
        const l = lists.find((x) => x.id === id);
        return !!l && canOpenNamedList(auth, l);
      }, (l) => isNewLeadsStage(auth.industryId, l)); // EDGEX-281: same rule as the page

      if (listSlug) {
        const targetList = lists.find((l) => l.slug === listSlug);
        if (!targetList) {
          log.info({ listSlug }, "List not found");
          return apiForbidden();
        }
        // Staging lists (e.g. New Leads) are admin/owner only — direct URL/param
        // bypass must 403 the same way the page 404s (page.tsx: `notFound()`).
        if (targetList.is_staging && !isAdminOrOwner) return apiForbidden();
        const accessible = canAccessList(
          auth.permissions,
          targetList.access as { mode: string; positionIds?: string[] },
          auth.positionId,
          targetList.id,
        );
        if (!accessible) return apiForbidden();
        // The recycle bin is a real lead_lists row (slug "delete") whose access/staging
        // gates above still apply — but instead of filtering to its list_id, it flips
        // the query to the soft-deleted set and skips every other list filter (a
        // deleted lead's old list_id is irrelevant; the bin spans all lists).
        if (targetList.slug === "delete") {
          onlyDeleted = true;
        } else {
          resolvedListId = targetList.id;
        }
      } else if (funnelKey) {
        // it_agency funnel workspace: all of the funnel's stage-lists at once,
        // access-filtered exactly like the page's activeFunnelLists.
        funnelListIds = lists
          .filter((l) => l.funnel_key === funnelKey)
          .filter((l) =>
            canAccessList(
              auth.permissions,
              l.access as { mode: string; positionIds?: string[] },
              auth.positionId,
              l.id,
            ),
          )
          .map((l) => l.id);
      }
    }
  }

  // Scope enforcement: own (counselor) + team (branch manager, with §4.1 NULL-branch fallback).
  // Computed before the base query so visibleLeadsBase() can use it (uncapped; migration 179).
  const poolSlug = auth.industryId === "education_consultancy" && auth.positionSlug && auth.branchId
    ? (POSITION_ROUTE_MAP[auth.positionSlug] ?? null)
    : null;
  const scope = leadQueryScope(auth.permissions, auth.userId, auth.branchId, poolSlug);
  const useSharedPool = !contacts && !!(auth.branchId && isSharedPoolList(auth.permissions, resolvedListId));

  // Own-scope AND branch-scope both route through the uncapped visibility RPC (needs
  // the RLS-context client for auth.uid() — leads_visible_to_user() gates on it for
  // every p_scope, not just 'own'). Shared-pool and unrestricted (owner/admin) stay on
  // the plain service-client query. Branch scope used to keep its own narrower,
  // hand-rolled `.or()` clause built from an unbounded `lead_branches` fetch — that's
  // the 68KB-URL 503 (>1,855 shared ids) and the silent 1,000-row PostgREST truncation
  // this fix removes. leads_visible_to_user()'s branch predicate is a strict superset
  // (also matches unassigned leads whose branch_id matches) and is what dashboard/
  // insights/pipeline counts already use — collapsing onto it is the fix, not a
  // side effect (see docs/BRANCH-SCOPE-TRUNCATION-503-BRIEF.md).
  const useVisibilityRpc = !contacts && !useSharedPool && ((scope.restrictToSelf && scope.userId) || !!scope.branchId);
  // Collaborator filter needs an inner-join embed to filter on lead_collaborators.user_id
  // rather than resolving matching lead ids client-side first — a popular collaborator can
  // hold 1000+ historical leads (four Admizz interns hold 1,272-1,319), and bridging that
  // through a caller-built `.in("id", [...])` array is exactly the undici 16KB-URL pattern
  // that caused the 300-id visibility bug (non-negotiable #1). PostgREST compiles a filter
  // on an embedded to-many resource to an EXISTS-style semi-join, so it does not duplicate
  // parent rows the way a literal SQL INNER JOIN would — confirmed against this repo's other
  // paginated+counted `!inner` filters (e.g. badge-counts route.ts). RETURNS SETOF leads on
  // leads_visible_to_user() (migration 179) means the embed works over the RPC path too.
  // Widened to `string` (not the LEADS_LIST_COLUMNS literal type) — the join-embed
  // branch isn't a shape select()'s compile-time parser recognizes, which otherwise
  // collapses inference to `ParserError` (see the LEADS_LIST_COLUMNS comment above).
  // The `data as Lead[]` / `Record<string, unknown>` casts below already carry the
  // real typing, same as every other dynamically-shaped query in this route.
  //
  // Which embeds are needed is now planFilter's job (filterPlan.embeds), not a
  // direct collaboratorIds.length check — planFilter already validated the tree
  // (422'd above if bad), so by the time we're here every embed it names is safe
  // to add to the select. `.select()` must be called before compileFilter (which
  // itself never calls .select() — see compile.ts's module doc comment), hence
  // filterPlan is computed above, before the query is even built.
  //
  // OWN / BRANCH SCOPE (useVisibilityRpc): a PostgREST filter on an EMBEDDED table cannot run over
  // an RPC base — it is resolved against the RPC's own `pgrst_call` alias (42703 "column
  // pgrst_call.user_id does not exist", the 2026-08-25 prod incident, still failing for the data
  // request itself on some PostgREST versions). So for those callers the Collaborators "is any of"
  // condition is lifted out of the tree and applied in SQL by
  // leads_visible_to_user_with_collaborators() (migration 255); only the REST of the tree is compiled,
  // and no collaborators embed is selected for it. Owner/admin (plain table) keep the embed filter.
  const listSplit = collaboratorExclusion
    ? { collaboratorIds: null as string[] | null, rest: noneSplit.rest }
    : useVisibilityRpc
      ? splitCollaboratorAnyOf(filterTree)
      : { collaboratorIds: null as string[] | null, rest: filterTree };
  const listPlan = listSplit.collaboratorIds ? planFilter(listSplit.rest, filterRegistry, compileCtx) : filterPlan;
  // planFilter already accepted the full tree, and removing a condition can't make the rest invalid.
  const listEmbeds = listPlan.ok ? listPlan.embeds : filterPlan.embeds;
  const hasCollaboratorsEmbed = listEmbeds.includes("lead_collaborators!inner(user_id)");
  const selectColumns: string = listEmbeds.length > 0 ? `${LEADS_LIST_COLUMNS},${listEmbeds.join(",")}` : LEADS_LIST_COLUMNS;

  // §COUNT-SPLIT (2026-08-25, prod incident): PostgREST composes `count: "exact"` over
  // an RPC-based FROM (useVisibilityRpc — own/branch scope) by wrapping the call as
  // `pgrst_call` and adding a `count(*) OVER()` window function alongside the row
  // projection. Combined with the Collaborators embed's referencedTable-scoped filter,
  // that composition resolves the filter against `pgrst_call` instead of the joined
  // `lead_collaborators` table — confirmed live (branch manager, Collaborators filter,
  // first load): 42703 "column pgrst_call.user_id does not exist", hint "owner_id" (a
  // real `leads` column — RETURNS SETOF leads is what `pgrst_call` resolves to here).
  // A `head: true` count-only call builds a structurally simpler `SELECT count(*) FROM
  // (...)` — no window function, no row projection — which sidesteps this composition
  // entirely. Owner/admin (plain `.from("leads")`, not the RPC) never hits it — that
  // combo is already proven safe (badge-counts/route.ts's own `!inner` + count:exact),
  // so it's deliberately left on the single combined call below.
  const wantsSplitCount = hasCollaboratorsEmbed && wantCount && useVisibilityRpc;
  const countOpts = wantCount && !wantsSplitCount ? { count: "exact" as const } : {};

  // Async scope-narrowing lookups — resolved ONCE up front (not inside buildScopedQuery)
  // so a split count call and the data call below see the exact same member-id
  // snapshot and never cost a second branchMemberIds() round trip.
  let sharedPoolMemberIds: string[] | null = null;
  if (useSharedPool) {
    // auth.branchMemberIds is empty for own-scope, so resolve explicitly.
    sharedPoolMemberIds = await branchMemberIds(supabase, auth.tenantId, auth.branchId!);
    assignedTo = null;
  } else if (scope.restrictToSelf && !contacts) {
    assignedTo = null; // self-scoped users: ignore any client assignedTo param — visibility already applied above
  }
  // scope.branchId (non-shared-pool): no further filter needed here — the base query
  // below already routes through visibleLeadsBase()'s branch-scope RPC, which is the
  // uncapped, unbounded-URL-free replacement for the deleted lead_branches fetch + .or().

  // Admin branch focus filter (?branch_id= switcher) — honored ONLY for all-scope callers;
  // team/own users cannot widen or redirect their scope via this param. Same shape as
  // the shared-pool AND-filter above (both are "further restrict an already-resolved
  // 'all' scope by an assigned_to allowlist") — the facets branch below reuses whichever
  // of the two is active.
  // A raw non-UUID value here used to reach branchMemberIds()'s
  // .eq("branch_id", ...) against tenant_users.branch_id (a real uuid
  // column) unchecked, throwing a Postgres 22P02 and 503ing the whole list —
  // same UUID_RE guard as stageFilter/assignedTo above.
  const adminBranchFilterRaw = searchParams.get("branch_id");
  const adminBranchFilter = adminBranchFilterRaw && UUID_RE.test(adminBranchFilterRaw) ? adminBranchFilterRaw : null;
  let adminBranchMemberIds: string[] | null = null;
  if (adminBranchFilter && auth.permissions.leadScope === "all") {
    adminBranchMemberIds = await branchMemberIds(supabase, auth.tenantId, adminBranchFilter);
  }

  // Hoisted (not just applied inside buildScopedQuery below) so the facets=source branch
  // further down can pass the SAME resolved id set into lead_aggregates() instead of
  // re-deriving this scope logic a second time — see migration 194's ADDENDUM header.
  // adminBranchMemberIds wins when both are set, matching the original sequential
  // `.in()` application order (shared-pool applied first, admin-branch-filter second).
  const sharedPoolAssignedToAny: string[] | null = adminBranchMemberIds ?? sharedPoolMemberIds;

  // buildScopedQuery(execOpts) — every filter that applies to BOTH the data page and its
  // count, in one place. execOpts carries only the count/head shape (see the two call
  // sites below); every predicate this builds is otherwise identical either way, so a
  // split count call can never drift from the data it's counting.
  //
  // `variant` is how facet counts stay identical to the list (see facet-tree.ts): a facet
  // option's count is THIS builder run with head:true over the list's own tree, own axis
  // swapped for the option — so a count and the rows it promises are the same query.
  // Only the tree (and the select needed for its embeds) may differ; every scope
  // predicate below is shared, never re-implemented.
  const buildScopedQuery = (
    execOpts: { count?: "exact"; head?: boolean },
    variant?: { tree: FilterTree; select?: string },
  ) => {
    // Own / branch scope: the Collaborators "is any of" condition is applied in SQL, not as an
    // embedded-resource filter over the RPC (see listSplit above). The list reuses the split computed
    // once there; a facet variant (own axis swapped for one person) is split the same way.
    // Collaborators "is none of": lifted per tree (the list's, or a facet variant's) and run over the SQL function for
    // every role. A variant whose own axis was swapped (the Collaborator facet) has no exclusion left to lift.
    const variantNone = variant ? splitCollaboratorNoneOf(variant.tree) : noneSplit;
    const exclusion = variantNone.excludeIds
      ? { excludeIds: variantNone.excludeIds, includeIds: variantNone.includeIds }
      : null;
    const split = exclusion
      ? { collaboratorIds: null as string[] | null, rest: variantNone.rest }
      : variant
        ? useVisibilityRpc
          ? splitCollaboratorAnyOf(variant.tree)
          : { collaboratorIds: null as string[] | null, rest: variant.tree }
        : listSplit;
    const tree = split.rest;
    let cols = selectColumns;
    if (variant) {
      const variantPlan = planFilter(tree, filterRegistry, compileCtx);
      // The variant is the already-validated list tree plus one registry-valid condition,
      // so this can't fail in practice — throw (→ 503 via the facets try/catch) rather
      // than ever count with a filter silently dropped.
      if (!variantPlan.ok) throw new Error(`facet tree failed to plan: ${JSON.stringify(variantPlan.errors)}`);
      // A head:true count never reads rows, so select only what the embeds need.
      // (EDGEX-229: ?suggest= reads one value column instead of the id.)
      cols = [variant.select ?? "id", ...variantPlan.embeds].join(",");
    }
    let q = useVisibilityRpc || exclusion
      ? visibleLeadsBase(
          { user: userClient, service: supabase },
          auth.tenantId,
          // An exclusion outside own/branch scope (owner/admin, shared pool) takes the unrestricted function; the
          // shared-pool / admin-branch member filters below still apply on top, exactly as on the plain query.
          useVisibilityRpc ? scope : undefined,
          execOpts,
          { collaboratorIds: split.collaboratorIds, collaboratorExclusion: exclusion },
        ).select(cols)
      : supabase.from("leads").select(cols, execOpts).eq("tenant_id", auth.tenantId);

    q = onlyDeleted ? q.not("deleted_at", "is", null) : q.is("deleted_at", null);

    if (!includeConverted) {
      q = q.is("converted_at", null);
    }

    // "other" tagged people are contacts: only the Contacts page lists them, lead lists never do.
    q = contacts ? q.contains("tags", ["other"]) : q.not("tags", "cs", '{"other"}');
    if (contacts?.branchId) q = q.eq("branch_id", contacts.branchId);

    // Apply list/funnel filters — skipped entirely for the recycle bin (onlyDeleted spans
    // every list; a deleted lead's old list_id is not a filter axis there), mirroring
    // getLeads's applyFilters (src/lib/supabase/queries.ts).
    if (!onlyDeleted) {
      if (resolvedListId) {
        q = q.eq("list_id", resolvedListId);
      } else if (funnelListIds.length > 0) {
        q = q.in("list_id", funnelListIds);
      } else if (excludeListIds.length > 0) {
        // Master view: exclude leads in archive/staging lists
        q = q.or(`list_id.is.null,list_id.not.in.(${excludeListIds.join(",")})`);
      }
    }

    if (sharedPoolMemberIds) {
      q = q.in("assigned_to", sharedPoolMemberIds);
    }
    if (adminBranchMemberIds) {
      q = q.in("assigned_to", adminBranchMemberIds);
    }

    // Pipeline-access enforcement (dormant until Phase 3 when restrictive positions exist)
    if (!contacts && auth.permissions.pipelineAccess !== "all") {
      q = q.in("pipeline_id", [...auth.permissions.pipelineAccess.ids]);
    }

    if (assignedTo) {
      q = q.eq("assigned_to", assignedTo);
    }

    if (stageFilter) {
      q = q.eq("stage_id", stageFilter);
    }

    if (pipelineScope) {
      q = q.eq("pipeline_id", pipelineScope);
    }

    // ADVANCED-FILTERS-BRIEF Phase 2: every toolbar filter that used to be a
    // hand-written .eq/.in/.or/.contains/.gte chain here (status, search, form,
    // assignees, collaborators, source, tag, industry, created) now compiles
    // through the SAME compileFilter() call whether it came from ?f= or from
    // the legacy params via legacyLeadsParamsToTree — see filterTree/filterPlan
    // above. compileFilter never touches .select()/.from()/.rpc() (see its
    // module doc comment), so it's safe to call on `q` at this point regardless
    // of which branch (visibleLeadsBase RPC vs plain service query) built it.
    // `stage`/`list`/`funnel`/branch/pipeline/shared-pool SCOPE filters above
    // and below this call are deliberately untouched.
    const compiled = compileFilter(q, tree, filterRegistry, compileCtx);
    // Chained filters AND, so this narrows the list, the count and every facet built from this query.
    return fModeSearchTree ? compileFilter(compiled, fModeSearchTree, filterRegistry, compileCtx) : compiled;
  };

  // EDGEX-229: ?suggest=<field>[&suggest_q=…] — values already in the leads this user can see, for "suggestions as
  // you type". Early return; nothing below runs. The field is an allowlist mapped to a column server-side, the query
  // is the list's own buildScopedQuery (same visibility), reading only that column from the most recent
  // SUGGEST_SAMPLE_SIZE leads (see the SAMPLE CAP note in lib/leads/value-suggestions.ts). No counts are returned.
  const suggestField = searchParams.get("suggest");
  if (suggestField !== null) {
    if (!isLeadSuggestField(suggestField)) return apiError("INVALID_FIELD", "Unknown suggestion field", 400);
    try {
      const pages = Array.from({ length: Math.ceil(SUGGEST_SAMPLE_SIZE / SUGGEST_PAGE_SIZE) }, (_, i) => i);
      const values: unknown[] = [];
      for (const column of LEAD_SUGGEST_FIELDS[suggestField]) {
        const results = await Promise.all(
          pages.map((i) =>
            buildScopedQuery({}, { tree: filterTree, select: column })
              .not(column, "is", null)
              .order("created_at", { ascending: false })
              .order("id", { ascending: false })
              .range(i * SUGGEST_PAGE_SIZE, (i + 1) * SUGGEST_PAGE_SIZE - 1),
          ),
        );
        for (const { data, error } of results) {
          if (error) throw new Error(`suggest ${suggestField} failed: ${error.message}`);
          for (const row of (data ?? []) as unknown as Array<Record<string, unknown>>) values.push(row[column]);
        }
      }
      return apiSuccess({ field: suggestField, values: rankSuggestValues(values, searchParams.get("suggest_q")) });
    } catch (err) {
      log.error({ err }, "Failed to fetch lead value suggestions");
      return apiServiceUnavailable("Failed to fetch suggestions");
    }
  }

  const DAY_MS = 24 * 60 * 60 * 1000;
  const CREATED_WINDOW_MS: Record<string, number> = { today: DAY_MS, week: 7 * DAY_MS, month: 30 * DAY_MS };
  const createdAfter = createdFilter && createdFilter !== "all" && CREATED_WINDOW_MS[createdFilter]
    ? new Date(Date.now() - CREATED_WINDOW_MS[createdFilter])
    : null;

  // Opt-in facets (?facets=source | ?facets=source,assignee | …) — same "opt-in,
  // separate round-trip" shape as ?counts=1 (lead-lists route). Computed via
  // lead_aggregates() (migration 194 + its ADDENDUM) over every filter above EXCEPT
  // the dimension being faceted, per the brief. Recycle-bin (onlyDeleted) leads are
  // excluded from lead_aggregates unconditionally, so no facet is offered there — a
  // known, narrow gap (the recycle bin has no source/assignee dropdown today).
  //
  // FACET-COUNT-CONSISTENCY (supersedes the old "KNOWN GAP" note here): `assignee` and
  // `collaborator` are counted with buildScopedQuery() itself (below), so stage/pipeline/
  // branch/list scope and every filter shape are honored by construction. `source` and
  // `destination` still use lead_aggregates() (free-text option sets can't be enumerated
  // one-count-each); as of migration 253 that function takes the same stage/pipeline scope, so
  // `?stage=` / `?pipeline=` are honored there too. Only an un-translatable ?f= tree still
  // yields `null` = "no number" for those two — never a count that ignores part of the filter.
  //
  // ?facets=source ALONE keeps the exact pre-existing single-dimension response shape
  // (`{facet:"source", options}`) byte-for-byte — KanbanBoard.tsx (Phase 4 territory,
  // untouched here) depends on it. Any other combination (?facets=assignee,
  // ?facets=source,assignee, …) uses the new multi-facet shape (`{facets:{…}}`),
  // introduced by ADVANCED-FILTERS-BRIEF Phase 3 addendum §C to let leads-table.tsx
  // fetch source + assignee counts in one round-trip.
  const facetsParam = searchParams.get("facets");
  const requestedFacets = facetsParam
    ? (facetsParam.split(",").map((s) => s.trim()).filter(Boolean) as Array<"source" | "assignee" | "collaborator" | "destination" | "channel" | "account" | "campaign" | "summary">)
    : [];
  const legacySingleSourceFacet = requestedFacets.length === 1 && requestedFacets[0] === "source";

  if (requestedFacets.length > 0 && !onlyDeleted) {
    // ADVANCED-FILTERS-BRIEF Phase 3 addendum §E: pulled forward from Phase 5. A ?f=
    // tree CAN drive facet counts now, but only when it translates losslessly onto
    // lead_aggregates()'s fixed param list — treeToAggregateParams() is the single
    // gate for that. Any tree it can't express (OR groups, `contains`, unknown
    // fields/ops, …) keeps Phase 2's original counts:null behavior: passing a PARTIAL
    // translation would produce subtly WRONG counts, which is worse than none.
    //
    // FACET-COUNT-CONSISTENCY: that gate now only guards the two free-text facets that
    // still ride lead_aggregates() (source, destination — their option sets are open-ended,
    // so they can't be enumerated one-count-per-option). Assignee + collaborator no longer
    // depend on it: they are counted with the list's own query below and are exact for ANY
    // tree that can be faceted at all. When an aggregate-backed facet can't be answered
    // faithfully it comes back as `null` (= "no number", never a wrong or page-scoped one).
    let aggParams: LeadAggregateFilterParams | null = null;
    // lead_aggregates() counts leads, never contacts: on Contacts its facets say "no number".
    let aggregateFacetsAvailable = !contacts;
    if (rawFilterParam !== null) {
      const translated = treeToAggregateParams(filterTree, filterRegistry, compileCtx.now);
      if (!translated.ok) {
        log.info(
          { tenantId: auth.tenantId, reason: translated.reason },
          "source/destination facet counts skipped: ?f= tree not expressible in lead_aggregates()"
        );
        aggregateFacetsAvailable = false;
      } else if (!contacts) {
        aggParams = translated.params;
        // EDGEX-288: the tree's own status and the ?status= param both apply; two different ones = no faithful number.
        if (fModeStatus && aggParams.status && aggParams.status !== fModeStatus) aggregateFacetsAvailable = false;
      }
    }
    // Stage / pipeline scope reach lead_aggregates() via migration 253's p_stage_eq /
    // p_pipeline_eq (see baseFacetParams below), so a `?stage=` / `?pipeline=` no longer has to
    // hide Source/Destination counts. Pipeline ACCESS stays an allowlist array (pipelineIds);
    // the requested pipeline is an additional equality — a pipeline outside the allowlist
    // therefore yields zero, exactly like the list (`.in(...)` AND `.eq(...)`).
    const aggregatePipelineIds = auth.permissions.pipelineAccess !== "all" ? [...auth.permissions.pipelineAccess.ids] : null;

    // Match route.ts's `.in("pipeline_id", [])` semantics exactly: an empty allowlist
    // means the page returns zero leads, so every requested facet must be empty too.
    // aggregates.ts omits an empty p_pipeline_ids (→ NULL → no restriction), which
    // would otherwise count the whole tenant for a user whose list is empty.
    if (!contacts && auth.permissions.pipelineAccess !== "all" && auth.permissions.pipelineAccess.ids.size === 0) {
      return legacySingleSourceFacet
        ? apiSuccess({ facet: "source", options: [] })
        : apiSuccess({
            facets: Object.fromEntries(
              requestedFacets.map((f) => [f, f === "summary" ? { stages: 0, needFollowUp: 0 } : { options: [] }]),
            ),
          });
    }

    if (scope.restrictToSelf && !scope.userId) {
      throw new Error("leads/facets: scope.restrictToSelf requires scope.userId");
    }

    // Facet must follow the page: branch scope now resolves through the same
    // leads_visible_to_user() 'branch' predicate the base query uses above, not the
    // deleted 'ids_any' hand-rolled id-array path. Page and facet resolving to the
    // identical predicate is the whole point of this fix.
    const facetScope: "own" | "all" | "branch" =
      !useSharedPool && scope.restrictToSelf && scope.userId
        ? "own"
        : scope.branchId && !useSharedPool
          ? "branch"
          : "all";

    // Effective per-axis filter values: from the ?f= tree (via treeToAggregateParams)
    // when ?f= is present, else from the legacy toolbar params — exactly like the page
    // query's own filterTree/legacyLeadsParamsToTree split above. `search` and the
    // industry "__none__" sentinel have no tree-translation path (search is always
    // `contains`, rejected above; is_empty is rejected above too) — both are legacy-only.
    const effectiveStatus = rawFilterParam !== null ? (fModeStatus ?? aggParams?.status ?? null) : status || null;
    const assigneesIdsLegacy = assigneesTokens.filter((t) => t !== "unassigned" && UUID_RE.test(t));
    const wantsUnassignedLegacy = assigneesTokens.includes("unassigned");
    const effectiveAssigneesAny = rawFilterParam !== null ? (aggParams?.assigneesAny ?? null) : (assigneesIdsLegacy.length > 0 ? assigneesIdsLegacy : null);
    const effectiveIncludeUnassigned = rawFilterParam !== null ? !!aggParams?.includeUnassigned : wantsUnassignedLegacy;
    const validCollaboratorIdsLegacy = collaboratorIds.filter((id) => UUID_RE.test(id));
    const effectiveCollaboratorIds = rawFilterParam !== null ? (aggParams?.collaboratorIds ?? null) : (validCollaboratorIdsLegacy.length > 0 ? validCollaboratorIdsLegacy : null);
    const effectiveTag = rawFilterParam !== null ? (aggParams?.tag ?? null) : (tagFilter && tagFilter !== "all" ? tagFilter : null);
    const effectiveProspectIndustry = rawFilterParam !== null ? (aggParams?.prospectIndustry ?? null) : (industryFilter && industryFilter !== "all" && industryFilter !== "__none__" ? industryFilter : null);
    const effectiveProspectIndustryNone = rawFilterParam !== null ? false : industryFilter === "__none__";
    const effectiveFormConfigId = rawFilterParam !== null ? (aggParams?.formConfigId ?? null) : (formFilter && formFilter !== "all" && UUID_RE.test(formFilter) ? formFilter : null);
    const effectiveCreatedAfter = rawFilterParam !== null ? (aggParams?.createdAfter ?? null) : createdAfter;
    // Search is not expressible in the ?f= tree, so it is always read from its own param (list and counts must agree).
    const effectiveSearch = search ? search.replace(/[,().]/g, "") : null;
    // Source/Destination ride lead_aggregates(), whose p_search is ONE whole-string ILIKE on
    // first/last/email/phone with no display_id match — unlike the list (per-word name match +
    // display_id). Under a search those counts can't be faithful to the list, so they come back
    // null ("no number") rather than contradict it. The DB-side fix waits for EDGEX-163 part (a).
    const rpcSearchFaithful = !effectiveSearch;

    const baseFacetParams = {
      tenantId: auth.tenantId,
      scope: facetScope,
      user: facetScope === "own" ? scope.userId : null,
      userBranchId: scope.userBranchId,
      crossPoolSlug: scope.crossBranchPoolListSlug,
      branchId: facetScope === "branch" ? scope.branchId : null,
      sharedPoolAssignedToAny,
      pipelineIds: aggregatePipelineIds,
      stageId: stageFilter,
      pipelineId: pipelineScope,
      status: effectiveStatus,
      collaboratorIds: effectiveCollaboratorIds,
      tag: effectiveTag,
      prospectIndustry: effectiveProspectIndustry,
      prospectIndustryNone: effectiveProspectIndustryNone,
      formConfigId: effectiveFormConfigId,
      createdAfter: effectiveCreatedAfter,
      // Mirror the page query's either/or (route.ts:309-316) exactly: an explicit list
      // wins outright, a funnel's list set wins next, and the archive/staging exclusion
      // only applies when neither is present. Passing more than one of these unconditionally
      // ANDs them in lead_aggregates — for a staging list that becomes `list_id = X AND
      // list_id NOT IN (…X…)`, an unsatisfiable predicate that zeroed the facet.
      listIdEq: resolvedListId,
      listIdAny: !resolvedListId && funnelListIds.length > 0 ? funnelListIds : null,
      excludeListIds:
        !resolvedListId && funnelListIds.length === 0 && excludeListIds.length > 0
          ? excludeListIds
          : null,
      search: effectiveSearch,
      includeConverted,
    };

    // Facets that are `null` in the response are "no number available" — the UI must show
    // the option without a count, never fall back to counting the loaded page.
    let sourceOptions: Awaited<ReturnType<typeof getSourceFacet>> | null | undefined;
    let assigneeOptions: FacetOption[] | null | undefined;
    let collaboratorOptions: FacetOption[] | null | undefined;
    let destinationOptions: Awaited<ReturnType<typeof getDestinationFacet>> | null | undefined;
    // EDGEX-204: Source channel / page-account / campaign (education). Counted with the list's own query, like assignee.
    let channelOptions: FacetOption[] | null | undefined;
    let accountOptions: FacetOption[] | null | undefined;
    let campaignOptions: FacetOption[] | null | undefined;
    // EDGEX-126 footer summary: numbers over the WHOLE filtered set (never the page). Each is null = "no number".
    let summary: { stages: number | null; needFollowUp: number | null } | undefined;
    try {
      if (requestedFacets.includes("summary")) {
        // Stages: number of Stage (lead list) values with >=1 lead in the filtered set.
        //  - Normal case: the `list` dimension of lead_aggregates() — same scope + filters as every other facet, ONE RPC.
        //  - With a search box term (or a tree lead_aggregates() cannot take): the RPC cannot answer faithfully
        //    (its p_search has no display-id match, unlike the list's search), so count each list with the
        //    list's OWN query (buildScopedQuery + `stage` = that list, head:true) and tally the non-empty ones.
        //    Bounded by the tenant's number of lead lists (~10), run in parallel.
        let stages: number | null = null;
        if (aggregateFacetsAvailable && !effectiveSearch) {
          stages = (
            await getListFacet({
              ...baseFacetParams,
              assigneesAny: effectiveAssigneesAny,
              includeUnassigned: effectiveIncludeUnassigned,
            })
          ).length;
        } else if (filterRegistry.stage) {
          const { data: listRows, error: listErr } = await supabase.from("lead_lists").select("id").eq("tenant_id", auth.tenantId);
          if (listErr) throw new Error(`summary stage lists failed: ${listErr.message}`);
          const perList = await Promise.all(
            (listRows ?? []).map(async (l) => {
              const t = treeWithCondition(filterTree, { id: `summary:stage:${l.id}`, field: "stage", op: "is_any_of", value: [l.id as string] });
              if (!t) return null;
              const { count, error: cErr } = await buildScopedQuery({ head: true, count: "exact" }, { tree: t });
              if (cErr) throw new Error(`summary stage count failed: ${cErr.message}`);
              return count ?? 0;
            }),
          );
          stages = perList.some((c) => c === null) ? null : perList.filter((c) => (c ?? 0) > 0).length;
        }
        // Need follow-up: ONE head:true count from the list's own buildScopedQuery with the EXISTING
        // `follow_up_needed` registry condition AND-ed on (COUNT-SPLIT rule). Equals adding the
        // "Follow-up needed" filter. Only education offers the field; a top-level OR tree -> null.
        let needFollowUp: number | null = null;
        const followTree = filterRegistry.follow_up_needed
          ? treeWithCondition(filterTree, { id: "summary:follow_up", field: "follow_up_needed", op: "is_true" })
          : null;
        if (followTree) {
          const { count, error: followErr } = await buildScopedQuery({ head: true, count: "exact" }, { tree: followTree });
          if (followErr) throw new Error(`summary follow-up count failed: ${followErr.message}`);
          needFollowUp = count ?? 0;
        }
        summary = { stages, needFollowUp };
      }
      if (requestedFacets.includes("source")) {
        // Source facet: cross-filtered by the current assignee selection (there's no
        // "source" axis to exclude — it has no p_source param at all).
        sourceOptions = aggregateFacetsAvailable && rpcSearchFaithful
          ? await getSourceFacet({
              ...baseFacetParams,
              assigneesAny: effectiveAssigneesAny,
              includeUnassigned: effectiveIncludeUnassigned,
            })
          : null;
      }
      if (requestedFacets.includes("destination")) {
        // Destination facet (migration 208): cross-filtered by every other active
        // axis via baseFacetParams, same as source — there is no p_destination self-
        // filter param on the RPC (this axis has no way to filter the base query yet,
        // matching source's own precedent), so nothing needs to be omitted here.
        destinationOptions = aggregateFacetsAvailable && rpcSearchFaithful ? await getDestinationFacet(baseFacetParams) : null;
      }

      // ── EDGEX-204: the four profile Source fields ───────────────────────────────────────────────────────────────
      // Channel / page-account / campaign (and Source category when lead_aggregates() cannot take the tree, e.g. a Channel
      // filter is active) are counted exactly like assignee below: ONE head:true count per candidate value, from the list's
      // own buildScopedQuery with the field's own axis swapped for that value. The candidate NAMES only come from
      // discovery (the tenant's option lists + the values on its most recent leads); a name never carries a number
      // itself, and a value with no leads in this user's scope is dropped (so a counselor never sees a value they can't
      // reach). Values older than the 1000 most recent leads that are not an option are not offered (documented limit).
      const wantsValueAxes = (["channel", "account", "campaign"] as const).filter((f) => requestedFacets.includes(f));
      const sourceFourAxes = {
        source: { field: "source", column: "intake_source", kind: "category" },
        channel: { field: "source_channel", column: "intake_medium", kind: "channel" },
        account: { field: "source_account", column: "intake_account", kind: "account" },
        campaign: { field: "source_campaign", column: "intake_campaign", kind: null },
      } as const;
      // Same rule compileFilter applies: an industry-gated field is only usable by the industries it lists.
      const fieldOffered = (key: string) => {
        const f = filterRegistry[key];
        return !!f && (!f.industries || (!!auth.industryId && f.industries.includes(auth.industryId)));
      };
      const countValueAxis = async (axis: keyof typeof sourceFourAxes): Promise<FacetOption[] | null> => {
        const def = sourceFourAxes[axis];
        if (!fieldOffered(def.field)) return null; // not offered to this industry
        if (!treeForFacetOption(filterTree, def.field, "probe")) return null; // top-level OR: no faithful number
        const candidates = await discoverSourceValues(def.column, def.kind);
        const started = Date.now();
        const options = await countFacetOptions(candidates, (candidate) =>
          // COUNT-SPLIT rule: always a head-only count, never count:"exact" + data.
          buildScopedQuery({ head: true, count: "exact" }, { tree: treeForFacetOption(filterTree, def.field, candidate)! }),
        );
        log.info({ tenantId: auth.tenantId, axis: def.field, queries: candidates.length, ms: Date.now() - started }, "Facet counted from list query");
        return options;
      };
      const discoverSourceValues = async (column: string, kind: "category" | "channel" | "account" | null): Promise<string[]> => {
        const found = new Map<string, number>();
        const bump = (v: unknown, n = 1) => {
          if (typeof v !== "string") return;
          const t = v.trim();
          if (t) found.set(t, (found.get(t) ?? 0) + n);
        };
        // The values on the tenant's most recent leads (one page; PostgREST returns at most 1000 rows).
        const { data: recent, error: recentErr } = await supabase
          .from("leads")
          .select(column)
          .eq("tenant_id", auth.tenantId)
          .is("deleted_at", null)
          .not(column, "is", null)
          .order("created_at", { ascending: false })
          .limit(1000);
        if (recentErr) throw new Error(`source facet discovery failed: ${recentErr.message}`);
        for (const row of (recent ?? []) as unknown as Array<Record<string, unknown>>) bump(row[column]);
        if (kind) {
          for (const o of DEFAULT_SOURCE_OPTIONS[kind]) bump(o.value, 0);
          const { data: opts } = await supabase.from("lead_source_options").select("value").eq("tenant_id", auth.tenantId).eq("kind", kind);
          for (const o of (opts ?? []) as Array<{ value?: string }>) bump(o.value, 0);
        }
        return [...found.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, MAX_SOURCE_FACET_CANDIDATES).map(([v]) => v);
      };
      if (wantsValueAxes.length > 0) {
        // The three axes are independent: run them side by side (each is already capped at 6 concurrent counts).
        const counted = await Promise.all(wantsValueAxes.map(async (axis) => [axis, await countValueAxis(axis)] as const));
        for (const [axis, options] of counted) {
          if (axis === "channel") channelOptions = options;
          else if (axis === "account") accountOptions = options;
          else campaignOptions = options;
        }
        // Source category normally rides lead_aggregates(); when a Channel / account / campaign filter is on the tree it cannot
        // express it, so count the category with the list's own query instead (never a number that ignores a filter).
        if (requestedFacets.includes("source") && sourceOptions === null && fieldOffered("source_channel")) {
          sourceOptions = await countValueAxis("source");
        }
      }

      // Assignee + collaborator: counted with the list's OWN query (buildScopedQuery),
      // one head:true count per candidate person, own axis swapped for that person and
      // every other filter/scope/stage/pipeline predicate shared with the page — so the
      // number beside a name is, by construction, the row count that name will give.
      // (Replaces lead_aggregates()'s `counselor` / `collaborator` dimensions here.)
      const wantsAssignee = requestedFacets.includes("assignee");
      const wantsCollaborator = requestedFacets.includes("collaborator");
      if (wantsAssignee || wantsCollaborator) {
        const { data: memberRows, error: memberErr } = await supabase
          .from("tenant_users")
          .select("user_id")
          .eq("tenant_id", auth.tenantId);
        if (memberErr) throw new Error(`facet candidates failed: ${memberErr.message}`);
        const memberIds = (memberRows ?? []).map((m) => m.user_id as string);

        const countAxis = async (field: "assignees" | "collaborators", candidates: string[]): Promise<FacetOption[] | null> => {
          // A tree that can't be faceted faithfully (top-level OR) → "no number".
          if (!treeForFacetOption(filterTree, field, candidates[0] ?? "probe")) return null;
          const started = Date.now();
          const options = await countFacetOptions(candidates, (candidate) =>
            // COUNT-SPLIT rule: always a head-only count, never count:"exact" + data.
            buildScopedQuery(
              { head: true, count: "exact" },
              { tree: treeForFacetOption(filterTree, field, candidate)! },
            ),
          );
          log.info(
            { tenantId: auth.tenantId, axis: field, queries: candidates.length, ms: Date.now() - started },
            "Facet counted from list query"
          );
          return options;
        };

        if (wantsAssignee) assigneeOptions = await countAxis("assignees", [...memberIds, "unassigned"]);
        if (wantsCollaborator) {
          // FORMER MEMBERS: lead_collaborators rows outlive team membership (they persist so a
          // user keeps view access after a reassignment, and outlive the user's removal from the
          // tenant), so leads can carry collaborators who are no longer in tenant_users. The team
          // list can't offer them, so DISCOVER their ids from lead_aggregates()'s collaborator
          // dimension (which has no team-membership restriction) and then COUNT each one exactly
          // with the list's own query like everyone else — discovery only names candidates, it
          // never supplies a number. Best-effort: if discovery fails or the tree can't be
          // translated, the picker simply lacks the former members (never a wrong count).
          const memberSet = new Set(memberIds);
          let formerIds: string[] = [];
          if (aggregateFacetsAvailable) {
            try {
              const discovered = await getCollaboratorFacet({ ...baseFacetParams, collaboratorIds: null, search: null });
              formerIds = discovered.map((o) => o.name).filter((id) => !memberSet.has(id)).slice(0, 50);
            } catch (err) {
              log.warn({ err }, "former-collaborator discovery failed; listing current members only");
            }
          }
          const counted = await countAxis("collaborators", [...memberIds, ...formerIds]);
          if (counted && formerIds.length > 0) {
            const formerSet = new Set(formerIds);
            const labels = new Map<string, string>();
            await Promise.all(
              counted.filter((o) => formerSet.has(o.name)).map(async (o) => {
                try {
                  const { data } = await supabase.auth.admin.getUserById(o.name);
                  const meta = (data?.user?.user_metadata ?? {}) as { full_name?: string; name?: string };
                  labels.set(o.name, meta.full_name || meta.name || data?.user?.email || "Former member");
                } catch {
                  labels.set(o.name, "Former member");
                }
              }),
            );
            collaboratorOptions = counted.map((o) =>
              formerSet.has(o.name) ? { ...o, former: true, label: labels.get(o.name) ?? "Former member" } : o,
            );
          } else {
            collaboratorOptions = counted;
          }
        }
      }
    } catch (err) {
      log.error({ err }, "Failed to fetch lead facets");
      return apiServiceUnavailable("Failed to fetch lead facets");
    }

    if (legacySingleSourceFacet) {
      log.info({ tenantId: auth.tenantId, options: sourceOptions?.length ?? 0 }, "Source facet fetched");
      return sourceOptions === null
        ? apiSuccess({ facet: "source", options: [], counts: null })
        : apiSuccess({ facet: "source", options: sourceOptions ?? [] });
    }

    log.info({ tenantId: auth.tenantId, facets: requestedFacets }, "Lead facets fetched");
    const facetEntry = <T,>(options: T[] | null | undefined) =>
      options === undefined ? undefined : options === null ? null : { options };
    return apiSuccess({
      facets: {
        ...(sourceOptions !== undefined ? { source: facetEntry(sourceOptions) } : {}),
        ...(assigneeOptions !== undefined ? { assignee: facetEntry(assigneeOptions) } : {}),
        ...(collaboratorOptions !== undefined ? { collaborator: facetEntry(collaboratorOptions) } : {}),
        ...(destinationOptions !== undefined ? { destination: facetEntry(destinationOptions) } : {}),
        ...(channelOptions !== undefined ? { channel: facetEntry(channelOptions) } : {}),
        ...(accountOptions !== undefined ? { account: facetEntry(accountOptions) } : {}),
        ...(campaignOptions !== undefined ? { campaign: facetEntry(campaignOptions) } : {}),
        ...(summary !== undefined ? { summary } : {}),
      },
    });
  }

  // buildScopedQuery() is only invoked here, past every `?facets=` early return above —
  // NOT right after it's defined. A split count (below) is a real network round trip
  // (unlike merely building an unexecuted query object), and a facets-only request never
  // touches `query`/`splitTotal` at all; invoking it earlier would fire that extra RPC
  // call on every facets request that happens to combine the Collaborators filter with
  // branch/own scope, for a result that's thrown away by the return above.
  let splitTotal: number | null = null;
  if (wantsSplitCount) {
    const { count: exactCount, error: splitCountError } = await buildScopedQuery({ head: true, count: "exact" });
    if (splitCountError) {
      log.error({ err: splitCountError }, "Failed to fetch leads");
      return apiServiceUnavailable("Failed to fetch leads");
    }
    splitTotal = exactCount ?? 0;
  }

  let query = buildScopedQuery(countOpts);

  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  // created_at DESC, id DESC is index-ordered (idx_leads_tenant_created_active) — no
  // sort node, no page drift. Non-default sort keys still get id DESC as the final
  // tiebreaker so ties never reshuffle rows between pages.
  for (const col of sortColumns) {
    query = query.order(col, { ascending: sortAscending, nullsFirst: sortField?.sortNullsFirst });
  }
  query = query.order("id", { ascending: false });

  const { data, error, count } = await query.range(from, to);

  if (error) {
    log.error({ err: error }, "Failed to fetch leads");
    return apiServiceUnavailable("Failed to fetch leads");
  }

  // -1 sentinel: count was skipped (?count=0, §3 — exact count is ~432ms on Admizz's
  // 16,898 rows). The caller must have a cached total from a prior count=1 response
  // for the same filter set before it ever sends count=0; apiPaginated cannot enforce
  // that contract, only signal "not computed" instead of silently lying with 0.
  // wantsSplitCount: the real count came from the separate head-only call above —
  // `count` on THIS response is null (countOpts was {} for this query, see §COUNT-SPLIT).
  const total = wantCount ? (wantsSplitCount ? (splitTotal ?? 0) : (count ?? 0)) : -1;
  log.info({ total, page, pageSize, wantCount }, "Leads fetched");

  // Strip the lead_collaborators embed — it only existed to filter (see selectColumns
  // above), it is not part of the Lead shape the client expects. `data`'s inferred type
  // is the widened-string fallback (see selectColumns above), hence the `unknown` hop.
  const strippedData: Array<Record<string, unknown>> = hasCollaboratorsEmbed
    ? (data as unknown as Array<Record<string, unknown>>).map((row) => {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { lead_collaborators, ...rest } = row;
        return rest;
      })
    : (data as unknown as Array<Record<string, unknown>>) ?? [];

  // Kanban-card checklist + task rollups (PIPELINE-CARD-REDESIGN) — cheap at page
  // size <=100; the list-view table simply ignores these four extra fields.
  const pageLeadIds = strippedData.map((row) => row.id as string);
  const [checklistCounts, taskCounts] = await Promise.all([
    getChecklistCounts(auth.tenantId, pageLeadIds),
    getTaskCounts(auth.tenantId, pageLeadIds),
  ]);
  const responseData = strippedData.map((row) => {
    const id = row.id as string;
    const checklist = checklistCounts[id];
    const tasks = taskCounts[id];
    return {
      ...row,
      checklist_total: checklist?.total ?? 0,
      checklist_completed: checklist?.completed ?? 0,
      task_total: tasks?.total ?? 0,
      task_completed: tasks?.completed ?? 0,
    };
  });

  return apiPaginated(responseData as unknown as Lead[], {
    page,
    pageSize,
    total,
    totalPages: total === -1 ? -1 : Math.ceil(total / pageSize),
  });
}

export async function POST(request: NextRequest) {
  const response = await handlePost(request);
  return withCors(response);
}

async function handlePost(request: NextRequest) {
  const requestId = crypto.randomUUID();
  const ip = getClientIp(request);
  const userAgent = request.headers.get("user-agent") || null;
  const log = createRequestLogger({
    requestId,
    method: "POST",
    path: "/api/v1/leads",
    ip,
  });

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return apiValidationError({ body: ["Invalid JSON body"] });
  }

  // Validate tenant_id is present and valid
  const { valid, errors } = validate(body, {
    tenant_id: [required("tenant_id"), isUUID()],
  });
  if (!valid) return apiValidationError(errors);

  // Validate optional IT-agency fields
  const { valid: validExtra, errors: extraErrors } = validate(body, {
    company_name: [optionalMaxLength(255)],
    designation: [optionalMaxLength(255)],
    prospect_industry: [isIn([...PROSPECT_INDUSTRY_VALUES])],
    salutation: [isIn([...SALUTATION_VALUES])],
    company_email: [optionalMaxLength(255), isEmail()],
  });
  if (!validExtra) return apiValidationError(extraErrors);

  // EDGEX-307: before any lookup or write. A hidden value must never be saved, and our own keys never come from outside.
  const hidden = hiddenValueErrors(body, ["phone", "email", "company_email"]);
  if (hidden) return apiValidationError(hidden);
  const badKey = refusedOutsideKey(body.idempotency_key);
  if (badKey) return apiValidationError({ idempotency_key: [badKey] });

  const tenantId = body.tenant_id as string;

  // Rate limit by tenant + IP
  const rateResult = await checkRateLimit(
    `form_submit:${tenantId}:${ip}`,
    FORM_SUBMIT_LIMIT
  );
  if (!rateResult.allowed) {
    if (rateResult.retryAfterSeconds > 0) {
      return apiRateLimited(rateResult.retryAfterSeconds);
    }
    return apiServiceUnavailable("Rate limiter unavailable");
  }

  const supabase = await createServiceClient();

  // Verify tenant exists
  const { data: tenant } = await supabase
    .from("tenants")
    .select("id, slug, industry_id, name")
    .eq("id", tenantId)
    .single();

  if (!tenant) return apiNotFound("Tenant");

  // Fetch form config early — feeds both branch resolution below and pipeline
  // resolution/schema validation further down (phone-parsing IIFE fetches steps
  // separately).
  let formConfig: {
    id: string;
    target_pipeline_id?: string | null;
    steps?: FormStep[] | null;
    attribution?: { default_branch_id?: string | null } | null;
    autoresponder?: FormConfig["autoresponder"];
  } | null = null;
  if (body.form_config_id) {
    const { data: fc } = await supabase
      .from("form_configs")
      .select("id, target_pipeline_id, steps, attribution, autoresponder")
      .eq("id", body.form_config_id as string)
      .eq("tenant_id", tenantId)
      .maybeSingle();
    formConfig = fc ?? null;
  }

  // ── Branch resolution (insert path only) ────────────────────────────────
  // Read active-branch cookie from the header switcher.
  // "all" / "overall" / empty = Overall view → treat as no active branch.
  const cookieStore = await cookies();
  const edgexBranchVal = cookieStore.get("edgex_branch")?.value ?? null;

  // Optional session auth for creator's branch affiliation (step 3).
  // Dashboard callers have a session; unauthenticated / widget callers return null.
  const dashAuth = await authenticateRequest();

  // Validate the cookie against the caller's real tenant branches — a stale cookie
  // (leftover from another tenant / a deleted branch) must not silently attribute
  // the new lead to the wrong branch. No session (widget/unauthenticated callers) → no
  // tenant context to validate against, so the cookie is ignored either way.
  const validBranchIds =
    dashAuth && dashAuth.entitlements.maxBranches > 1
      ? await getBranchIds(dashAuth.tenantId)
      : [];
  const cookieBranchId = dashAuth ? resolveEffectiveBranch(edgexBranchVal, validBranchIds) : null;

  const creationBranchId = await resolveLeadBranch(supabase, {
    tenantId,
    explicitBranchId: (body.branch_id as string | null | undefined) || null,
    cookieBranchId,
    callerBranchId: dashAuth?.branchId ?? null,
    formDefaultBranchId: formConfig?.attribution?.default_branch_id || null,
  });
  // ── End branch resolution ────────────────────────────────────────────────

  // Validate assigned_to: must belong to this tenant if provided
  if (body.assigned_to !== undefined && body.assigned_to !== null && body.assigned_to !== "") {
    const { data: assigneeCheck } = await supabase
      .from("tenant_users")
      .select("user_id")
      .eq("tenant_id", tenantId)
      .eq("user_id", body.assigned_to as string)
      .single();

    if (!assigneeCheck) {
      return apiValidationError({ assigned_to: ["Assignee is not a member of this tenant"] });
    }
  }

  // Validate owner_id: must belong to this tenant if provided
  if (body.owner_id !== undefined && body.owner_id !== null && body.owner_id !== "") {
    const { data: ownerCheck } = await supabase
      .from("tenant_users")
      .select("user_id")
      .eq("tenant_id", tenantId)
      .eq("user_id", body.owner_id as string)
      .single();

    if (!ownerCheck) {
      return apiValidationError({ owner_id: ["Owner is not a member of this tenant"] });
    }
  }

  const idempotencyKey = body.idempotency_key as string | undefined;
  const leadId = body.lead_id as string | undefined;
  const sessionId = body.session_id as string | undefined;

  // Idempotency check
  if (idempotencyKey) {
    const { data: existing } = await supabase
      .from("leads")
      .select("*")
      .eq("tenant_id", tenantId)
      .eq("idempotency_key", idempotencyKey)
      .is("deleted_at", null)
      .single();

    if (existing) {
      log.info({ leadId: existing.id }, "Idempotent duplicate — returning existing lead");
      return apiSuccess({ id: existing.id }, 200);
    }
  }

  // Resolve status
  const resolvedStatus = (body.status as string) || (body.is_final ? "new" : "partial");

  // formConfig was already fetched above (feeds branch resolution too).

  const resolved = await resolveLeadPipelineAndStage(supabase, {
    tenantId,
    formConfig,
    explicitPipelineId: (body.pipeline_id as string | undefined) ?? null,
    statusSlug: resolvedStatus,
    strictStatus: false,
    log,
  });

  if (!resolved.ok) {
    if (resolved.reason === "no_pipeline") {
      return apiValidationError({ tenant_id: ["Tenant has no default pipeline configured"] });
    }
    return apiValidationError({ status: [`No matching pipeline stage for status "${resolvedStatus}"`] });
  }

  // Mode A schema validation — enforce on final submissions only
  if (body.is_final === true && formConfig?.steps && formConfig.steps.length > 0) {
    const schemaResult = validateSubmissionAgainstForm(formConfig.steps, buildSchemaValidationValues(body));
    if (!schemaResult.valid) return apiValidationError(schemaResult.errors);
  }

  // Build payload from body
  const leadPayload: Record<string, unknown> = {
    tenant_id: tenantId,
    pipeline_id: resolved.pipelineId,
    session_id: sessionId || body.session_id || null,
    step: body.step ?? 1,
    is_final: body.is_final ?? false,
    status: resolved.statusSlug,
    stage_id: resolved.stageId,
    first_name: body.first_name || null,
    last_name: body.last_name || null,
    email: body.email || null,
    // The public-form widget's phone field sends its own country-code
    // prefix directly (picked via its country dropdown); this is a
    // server-side backstop for that and for any caller posting a bare
    // local number.
    phone: normalizePhoneForStorage(String(body.phone || "").trim() || null),
    city: resolveCity(body),
    country: body.country || null,
    custom_fields: body.custom_fields || {},
    file_urls: body.file_urls || {},
    form_config_id: body.form_config_id || null,
    entity_id: body.entity_id || null,
    intake_source: body.intake_source || null,
    intake_medium: body.intake_medium || null,
    intake_campaign: body.intake_campaign || null,
    // EDGEX-204: education never stores a free-text legacy category; map it to the clean option (account / campaign / channel
    // are only filled when empty). Other industries are untouched.
    ...(tenant.industry_id === "education_consultancy" && typeof body.intake_source === "string" && body.intake_source.trim()
      ? (({ intake_source, intake_medium, intake_campaign, intake_account }) => ({
          intake_source,
          intake_medium,
          intake_campaign,
          ...(intake_account ? { intake_account } : {}),
        }))(
          normalizeLegacySource({
            intakeSource: body.intake_source,
            intakeMedium: body.intake_medium,
            intakeAccount: body.intake_account,
            intakeCampaign: body.intake_campaign,
          }),
        )
      : {}),
    ref_code: (body.ref_code as string | null | undefined) || null,
    form_source: (body.form_source as string | null | undefined) || null,
    preferred_contact_method: body.preferred_contact_method || null,
    tags: Array.isArray(body.tags) ? body.tags : (tenant.industry_id === "education_consultancy" ? ["student"] : []),
    assigned_to: body.assigned_to || null,
    company_name: body.company_name || null,
    designation: body.designation || null,
    prospect_industry: body.prospect_industry || null,
    owner_id: body.owner_id || null,
    salutation: body.salutation || null,
    company_email: body.company_email || null,
    // Education-only structured fields — normalized the same way as the public
    // submit route so every ingestion path produces identical, clean values.
    destinations: Array.isArray(body.destinations)
      ? await canonicalizeDestinationsForTenant(supabase, tenant.id, body.destinations)
      : [],
    field_of_study: normalizeFieldOfStudy(body.field_of_study as string | null | undefined),
    degree_level: normalizeDegreeLevel(body.degree_level as string | null | undefined),
    intake_term: (body.intake_term as string | null | undefined)?.trim() || null,
    ...coerceAcademicPayload(body),
    ...(idempotencyKey && { idempotency_key: idempotencyKey }),
  };

  // Country-aware phone format check — education_consultancy only, format-only
  // (doesn't make phone required). Runs after the phone-resolution IIFE above so
  // it validates the final "+<dial>-<local>" shape, not raw client input. Scoped
  // to is_final like the schema validation above it — the public form's
  // per-step savePartial() draft saves (is_final omitted) must never hard-fail
  // here, since failures there are swallowed client-side as non-blocking.
  if (tenant.industry_id === "education_consultancy" && body.is_final === true) {
    const { valid: validPhone, errors: phoneErrors } = validate(leadPayload, {
      phone: [isPhoneForCountry()],
    });
    if (!validPhone) return apiValidationError(phoneErrors);
  }

  // For tenants with lead-lists: assign new leads to the correct list when list_id not supplied.
  // Only applies to brand-new inserts — the update path strips list_id from its payload.
  // Check-in routing:
  //   counselor assigned → Prospects   (walk-in is handed off immediately)
  //   no counselor, lead-exec checker → Qualified (lead-exec owns it)
  //   no counselor, owner/admin/branch-mgr → Qualified (shared pool, assigned_to = null)
  // All other leads go to the intake list. Falls back to null if no matching list exists.
  // A non-admin staff member who creates a lead without a Stage must not have it routed
  // to the staging intake list ("New Leads", owner/admin only) — they'd lose sight of
  // their own lead. Place it in the first Stage they can open instead. Check-in keeps its
  // own routing; admin/owner creates and form-widget leads are unchanged.
  let requestedListId = (body.list_id as string | undefined) || null;
  if (
    !requestedListId &&
    dashAuth &&
    dashAuth.role !== "owner" &&
    dashAuth.role !== "admin" &&
    !body.form_config_id &&
    body.intake_medium !== "check_in" &&
    getFeatureAccess(tenant.industry_id, FEATURES.LEAD_LISTS)
  ) {
    const { data: tenantLists } = await supabase
      .from("lead_lists")
      .select("id, sort_order, is_staging, is_archive, is_intake, access")
      .eq("tenant_id", tenantId);
    const rows = (tenantLists ?? []) as unknown as (DefaultListCandidate & { is_intake: boolean })[];
    if (rows.some((l) => l.is_intake && l.is_staging)) {
      requestedListId = pickDefaultListForStaff(rows, (l) =>
        canAccessList(dashAuth.permissions, l.access, dashAuth.positionId, l.id)
      );
    }
  }

  if (!requestedListId) {
    const isCheckIn = body.intake_medium === "check_in";
    const isContactOnly = isCheckIn && Array.isArray(body.tags) && (body.tags as string[]).includes("other");
    if (isCheckIn && !isContactOnly) {
      const targetSlug = body.assigned_to ? "prospects" : "qualified";
      const { data: targetList } = await supabase
        .from("lead_lists")
        .select("id, pipeline_id")
        .eq("tenant_id", tenantId)
        .eq("slug", targetSlug)
        .limit(1)
        .maybeSingle();
      leadPayload.list_id = targetList?.id ?? null;
      if (targetList?.pipeline_id) {
        const landing = await getPipelineLandingStage(supabase, targetList.pipeline_id);
        if (landing) {
          leadPayload.pipeline_id = targetList.pipeline_id;
          leadPayload.stage_id = landing.id;
          leadPayload.status = landing.slug;
        }
      }

      if (!body.assigned_to) {
        if (dashAuth?.positionSlug === "lead-executive") {
          leadPayload.assigned_to = dashAuth.userId;
        } else {
          leadPayload.assigned_to = null;
        }
      }
    } else if (!isContactOnly) {
      const { data: intakeList } = await supabase
        .from("lead_lists")
        .select("id")
        .eq("tenant_id", tenantId)
        .eq("is_intake", true)
        .limit(1)
        .maybeSingle();
      leadPayload.list_id = intakeList?.id ?? null;
    }
    // isContactOnly → list_id stays null (no pipeline placement)
  } else {
    const explicitListId = requestedListId;
    if (explicitListId) {
      const { data: listCheck } = await supabase
        .from("lead_lists")
        .select("id, is_archive, pipeline_id")
        .eq("tenant_id", tenantId)
        .eq("id", explicitListId)
        .maybeSingle();
      if (!listCheck) {
        return apiValidationError({ list_id: ["List not found in this tenant"] });
      }
      if (listCheck.is_archive && !body.archive_reason) {
        return apiValidationError({ archive_reason: ["Archive reason is required when moving to an archive list"] });
      }
      // Align pipeline/stage/status to the chosen list's landing stage.
      // Without this the lead keeps the default-pipeline stage resolved above, whose slug
      // matches no stage in the list's pipeline → blank Status in lead detail.
      if (listCheck.pipeline_id) {
        const landing = await getPipelineLandingStage(supabase, listCheck.pipeline_id);
        if (landing) {
          leadPayload.pipeline_id = listCheck.pipeline_id;
          leadPayload.stage_id = landing.id;
          leadPayload.status = landing.slug;
        }
      }
    }
    leadPayload.list_id = explicitListId;
    if (body.archive_reason) leadPayload.archive_reason = body.archive_reason as string;
  }

  // Prospect-qualification gate (server backstop). Covers BOTH create paths — the check-in
  // auto-route above and an explicit list_id from AddLeadSheet — since either can resolve
  // leadPayload.list_id to the Prospects list.
  if (tenant.industry_id === "education_consultancy" && leadPayload.list_id) {
    const { data: finalList } = await supabase
      .from("lead_lists")
      .select("slug")
      .eq("id", leadPayload.list_id as string)
      .eq("tenant_id", tenantId)
      .maybeSingle();
    if (
      finalList?.slug === "prospects" &&
      !hasProspectQualification(leadPayload) &&
      !(dashAuth && canBypassProspectQualification(dashAuth.permissions.baseTier, dashAuth.positionSlug))
    ) {
      return apiValidationError({
        academic: ["Add the student's highest qualification (%/GPA) before moving to Prospects."],
      });
    }
  }

  // A lead created straight into the default ("Global") branch with a branch member as its assignee
  // starts in that member's branch (same rule as assigning later). An explicit branch_id wins.
  const leadBranchId = await creationBranchForAssignee(supabase, {
    tenantId,
    creationBranchId,
    explicitBranchId: (body.branch_id as string | null | undefined) || null,
    assigneeId: leadPayload.assigned_to as string | null,
  });

  // Education defense-in-depth: mirror the Add-Lead cascade server-side. On manual dashboard
  // creates by an admin/owner or branch-manager, an explicit assignee must hold a position
  // allowed for the chosen Stage — or be the manager of the lead's branch. Scoped to exactly
  // the creators who get the cascade UI, so counselor/lead-caller self-creation is untouched.
  const creatorGetsCascade =
    dashAuth?.role === "owner" ||
    dashAuth?.role === "admin" ||
    dashAuth?.positionSlug === "branch-manager";
  if (
    tenant.industry_id === "education_consultancy" &&
    body.intake_medium === "dashboard" &&
    creatorGetsCascade &&
    leadPayload.assigned_to &&
    leadPayload.list_id
  ) {
    const [{ data: listRow }, { data: assigneeRow }] = await Promise.all([
      supabase
        .from("lead_lists")
        .select("slug")
        .eq("id", leadPayload.list_id as string)
        .eq("tenant_id", tenantId)
        .maybeSingle(),
      supabase
        .from("tenant_users")
        .select("role, positions(slug)")
        .eq("user_id", leadPayload.assigned_to as string)
        .eq("tenant_id", tenantId)
        .maybeSingle(),
    ]);
    const posEmbed = Array.isArray(assigneeRow?.positions)
      ? (assigneeRow?.positions[0] ?? null)
      : assigneeRow?.positions;
    const assigneeSlug = (posEmbed as { slug?: string } | null)?.slug ?? null;
    const stageRule = {
      stageSlug: listRow?.slug ?? null,
      assigneeId: leadPayload.assigned_to as string,
      assigneeRole: assigneeRow?.role ?? null,
      assigneeSlug,
    };
    // Admin or a position that works the stage; else the manager of the branch the lead will END UP in
    // (leadBranchId — after any Global -> assignee-branch move; the Global branch itself has no manager).
    let permitted = isAssigneePermittedForStage(stageRule);
    if (!permitted && leadBranchId) {
      const { data: branchRow } = await supabase
        .from("branches")
        .select("manager_user_id")
        .eq("id", leadBranchId)
        .maybeSingle();
      permitted = isAssigneePermittedForStage({ ...stageRule, branchManagerId: branchRow?.manager_user_id ?? null });
    }
    // Only reject a known, mismatched funnel position; unknown positions fall through unblocked.
    if (assigneeSlug && !permitted) {
      return apiValidationError({
        assigned_to: [`Assignee is not permitted for the "${listRow?.slug ?? "selected"}" stage`],
      });
    }
  }

  // Set branch on insert path only; stripped from the update destructure below.
  leadPayload.branch_id = leadBranchId;

  // Normalised fields for identity resolution (used in both update + create paths)
  const normalizedEmail = normalizeEmail(leadPayload.email as string | null | undefined);
  const normalizedPhone = normalizePhone(leadPayload.phone as string | null | undefined);

  // Update path: lead_id + session_id provided
  if (leadId && sessionId) {
    const { data: existingLead } = await supabase
      .from("leads")
      .select("*")
      .eq("id", leadId)
      .eq("tenant_id", tenantId)
      .eq("session_id", sessionId)
      .is("deleted_at", null)
      .single();

    if (!existingLead) {
      return apiNotFound("Lead");
    }

    // Fall back to the draft's stored email/phone when the finalize payload omits them.
    // Without this, resolveLeadIdentity gets null and creates a standalone duplicate.
    const effectiveEmail = normalizedEmail ?? normalizeEmail((existingLead as Lead).email);
    const effectivePhone = normalizedPhone ?? normalizePhone((existingLead as Lead).phone);

    // ── Dedup fold on finalisation ──
    // Only runs when this step flips is_final to true (multi-step form completion).
    // Resolves identity BEFORE the update so the partial-unique index is never
    // hit by the draft itself.
    if (leadPayload.is_final === true) {
      const updateIdentity = await resolveLeadIdentity(supabase, {
        tenantId,
        normalizedEmail: effectiveEmail,
        normalizedPhone: effectivePhone,
      });

      // Fold: draft email matches a DIFFERENT canonical lead
      if (
        updateIdentity.match === "email" &&
        updateIdentity.existingLead &&
        updateIdentity.existingLead.id !== leadId
      ) {
        const canonical = updateIdentity.existingLead;
        const draftLead = existingLead as Lead;

        // Record submission against canonical (raw payload = assembled draft fields)
        let submissionId: string | undefined;
        try {
          submissionId = await recordSubmission(supabase, {
            tenantId,
            leadId: canonical.id,
            formConfigId: (draftLead.form_config_id as string | null) ?? null,
            sessionId,
            createdVia: "public_form",
            idempotencyKey: idempotencyKey ?? null,
            firstName: draftLead.first_name,
            lastName: draftLead.last_name,
            email: draftLead.email,
            phone: draftLead.phone,
            city: draftLead.city,
            country: draftLead.country,
            normalizedEmail: effectiveEmail,
            normalizedPhone: effectivePhone,
            customFields: draftLead.custom_fields as Record<string, unknown>,
            fileUrls: draftLead.file_urls as Record<string, unknown>,
            intakeSource: draftLead.intake_source,
            intakeMedium: draftLead.intake_medium,
            intakeCampaign: draftLead.intake_campaign,
            entityId: draftLead.entity_id,
            rawPayload: leadPayload,
            matchedExisting: true,
          });
        } catch { /* non-fatal */ }

        // Fill-empty patch on canonical
        const patch = applyCanonicalUpdate(canonical, {
          first_name: draftLead.first_name,
          last_name: draftLead.last_name,
          email: draftLead.email,
          phone: draftLead.phone,
          city: draftLead.city,
          country: draftLead.country,
          entity_id: draftLead.entity_id,
          custom_fields: draftLead.custom_fields as Record<string, unknown>,
          file_urls: draftLead.file_urls as Record<string, unknown>,
          tags: draftLead.tags,
        });
        if (Object.keys(patch).length > 0) {
          await supabase.from("leads").update(patch).eq("id", canonical.id).eq("tenant_id", tenantId);
        }

        // Soft-delete draft: merged_into=canonical, stays is_final=false (no index collision)
        await supabase
          .from("leads")
          .update({ deleted_at: new Date().toISOString(), merged_into: canonical.id })
          .eq("id", leadId)
          .eq("tenant_id", tenantId);

        const foldFormName = await resolveFormName(supabase, (draftLead.form_config_id as string | null) ?? null);
        void emitSubmissionAudit(supabase, {
          tenantId,
          leadId: canonical.id,
          submissionId: submissionId ?? null,
          isFirst: false,
          matchedExisting: true,
          formName: foldFormName,
          ipAddress: ip,
          userAgent,
          requestId,
        });
        void touchLastActivity(supabase, { leadId: canonical.id, tenantId });

        log.info({ draftId: leadId, canonicalId: canonical.id }, "Draft folded into canonical lead");
        // Smart assignment: the multi-step form just completed, so the lead that SURVIVES the fold is the one to place.
        if (!(draftLead as Lead).is_final) void requestSmartAssignment({ tenantId, leadId: canonical.id, assignedTo: canonical.assigned_to, requireWorkable: true });
        return apiSuccess({ id: canonical.id }, 200);
      }
    }

    // Normal update (no fold)
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { tenant_id: _tenantId, list_id: _listId, branch_id: _branchId, assigned_to: _assignedTo, ...updatePayload } = leadPayload;

    const { data: updated, error } = await supabase
      .from("leads")
      .update(updatePayload)
      .eq("id", leadId)
      .eq("tenant_id", tenantId)
      .select()
      .single();

    if (error) {
      log.error({ err: error }, "Failed to update lead");
      return apiServiceUnavailable("Failed to update lead");
    }

    log.info({ leadId }, "Lead updated");

    // Record submission on finalisation
    if (leadPayload.is_final === true) {
      try {
        const submissionId = await recordSubmission(supabase, {
          tenantId,
          leadId,
          formConfigId: (updated as Lead).form_config_id ?? null,
          sessionId,
          createdVia: "public_form",
          idempotencyKey: idempotencyKey ?? null,
          firstName: (updated as Lead).first_name,
          lastName: (updated as Lead).last_name,
          email: (updated as Lead).email,
          phone: (updated as Lead).phone,
          city: (updated as Lead).city,
          country: (updated as Lead).country,
          normalizedEmail: effectiveEmail,
          normalizedPhone: effectivePhone,
          customFields: (updated as Lead).custom_fields as Record<string, unknown>,
          fileUrls: (updated as Lead).file_urls as Record<string, unknown>,
          intakeSource: (updated as Lead).intake_source,
          intakeMedium: (updated as Lead).intake_medium,
          intakeCampaign: (updated as Lead).intake_campaign,
          entityId: (updated as Lead).entity_id,
          rawPayload: leadPayload,
          matchedExisting: false,
        });
        const updateFormName = await resolveFormName(supabase, (updated as Lead).form_config_id ?? null);
        void emitSubmissionAudit(supabase, {
          tenantId,
          leadId,
          submissionId,
          isFirst: true,
          matchedExisting: false,
          formName: updateFormName,
          ipAddress: ip,
          userAgent,
          requestId,
        });
        void touchLastActivity(supabase, { leadId, tenantId });
      } catch { /* non-fatal */ }
    }

    Promise.all([
      createAuditLog({
        tenantId,
        action: "lead.updated",
        entityType: "lead",
        entityId: leadId,
        ipAddress: ip,
        userAgent,
        requestId,
      }),
      emitEvent({
        tenantId,
        type: "lead.updated",
        entityType: "lead",
        entityId: leadId,
        payload: { step: (updated as Lead).step, is_final: (updated as Lead).is_final },
        requestId,
      }),
    ]);

    if (leadPayload.is_final === true) {
      // Smart assignment, exactly once: only when THIS update flipped is_final to true (a multi-step form completing),
      // never on a repeat save of an already-final lead. requestSmartAssignment skips an assigned lead; the run is idempotent per lead.
      if (!(existingLead as Lead).is_final) void requestSmartAssignment({ tenantId, leadId, assignedTo: (updated as Lead).assigned_to });
      void processEmailForwardRules({
        tenantId,
        lead: updated as Lead,
        newStageId: resolved.stageId,
      }).catch((err) => log.error({ err }, "Email rule on finalize failed"));

      if (formConfig) {
        void processFormAutoresponder(
          formConfig as FormConfig,
          updated as Lead,
          { isResubmission: false, tenant: { name: tenant.name } }
        ).catch(() => {});
        void processFormSmsAutoresponder(
          formConfig as FormConfig,
          updated as Lead,
          { isResubmission: false }
        ).catch(() => {});
      }
    }

    return apiSuccess({ id: leadId }, 200);
  }

  // Staff-created leads (Add Lead, Check-in, Inbox convert) are "manual" with the
  // creating user as the timeline actor; form-widget leads stay "public_form".
  const submissionAttribution = resolveSubmissionAttribution({
    dashboardUserId: dashAuth?.userId,
    formConfigId: body.form_config_id,
  });

  // Create path — run dedup when is_final (single-step form submissions)
  let createPhoneMatchIds: string[] = [];
  if (leadPayload.is_final === true) {
    const createIdentity = await resolveLeadIdentity(supabase, {
      tenantId,
      normalizedEmail,
      normalizedPhone,
    });
    createPhoneMatchIds = createIdentity.phoneMatchLeadIds;

    if (createIdentity.match === "email" && createIdentity.existingLead) {
      const canonical = createIdentity.existingLead;
      let submissionId: string | undefined;
      try {
        submissionId = await recordSubmission(supabase, {
          tenantId,
          leadId: canonical.id,
          formConfigId: leadPayload.form_config_id as string | null,
          sessionId: leadPayload.session_id as string | null,
          createdVia: submissionAttribution.createdVia,
          idempotencyKey: idempotencyKey ?? null,
          firstName: leadPayload.first_name as string | null,
          lastName: leadPayload.last_name as string | null,
          email: leadPayload.email as string | null,
          phone: leadPayload.phone as string | null,
          city: leadPayload.city as string | null,
          country: leadPayload.country as string | null,
          normalizedEmail,
          normalizedPhone,
          customFields: leadPayload.custom_fields as Record<string, unknown>,
          fileUrls: leadPayload.file_urls as Record<string, unknown>,
          intakeSource: leadPayload.intake_source as string | null,
          intakeMedium: leadPayload.intake_medium as string | null,
          intakeCampaign: leadPayload.intake_campaign as string | null,
          entityId: leadPayload.entity_id as string | null,
          rawPayload: leadPayload,
          matchedExisting: true,
        });
      } catch { /* non-fatal */ }

      const patch = applyCanonicalUpdate(canonical, {
        first_name: leadPayload.first_name as string | null,
        last_name: leadPayload.last_name as string | null,
        email: leadPayload.email as string | null,
        phone: leadPayload.phone as string | null,
        city: leadPayload.city as string | null,
        country: leadPayload.country as string | null,
        entity_id: leadPayload.entity_id as string | null,
        custom_fields: leadPayload.custom_fields as Record<string, unknown>,
        file_urls: leadPayload.file_urls as Record<string, unknown>,
        tags: leadPayload.tags as string[],
      });
      if (Object.keys(patch).length > 0) {
        await supabase.from("leads").update(patch).eq("id", canonical.id).eq("tenant_id", tenantId);
      }

      const createFoldFormName = await resolveFormName(supabase, leadPayload.form_config_id as string | null);
      void emitSubmissionAudit(supabase, {
        userId: submissionAttribution.actorUserId,
        createdVia: submissionAttribution.createdVia,
        tenantId,
        leadId: canonical.id,
        submissionId: submissionId ?? null,
        isFirst: false,
        matchedExisting: true,
        formName: createFoldFormName,
        ipAddress: ip,
        userAgent,
        requestId,
      });
      void touchLastActivity(supabase, { leadId: canonical.id, tenantId });
      (async () => {
        try {
          const fn = (canonical.first_name as string | null) || null;
          const ln = (canonical.last_name as string | null) || null;
          const leadName = `${fn || ""} ${ln || ""}`.trim() || "A lead";
          if (canonical.assigned_to) {
            await upsertThreadNotification({
              tenantId,
              userId: canonical.assigned_to,
              type: NotificationTypes.LEAD_CREATED,
              title: "Resubmission from existing lead",
              message: leadName,
              link: `/leads/${canonical.id}`,
            });
          } else {
            const adminIds = await getTenantAdminRecipients(supabase, tenantId);
            await Promise.all(
              adminIds.map((adminId) =>
                upsertThreadNotification({
                  tenantId,
                  userId: adminId,
                  type: NotificationTypes.LEAD_CREATED,
                  title: "Resubmission from existing lead",
                  message: leadName,
                  link: `/leads/${canonical.id}`,
                })
              )
            );
          }
        } catch (err) {
          log.error({ err }, "Failed to send resubmission notification");
        }
      })();

      // Re-fire the form autoresponder on resubmission (e.g. catalogue re-download).
      // fire_mode:"every" → sends again; fire_mode:"first" → skipped via isResubmission.
      if (formConfig) {
        void processFormAutoresponder(
          formConfig as FormConfig,
          { ...canonical, ...patch } as Lead,
          { isResubmission: true, tenant: { name: tenant.name } }
        ).catch(() => {});
        void processFormSmsAutoresponder(
          formConfig as FormConfig,
          { ...canonical, ...patch } as Lead,
          { isResubmission: true }
        ).catch(() => {});
      }

      log.info({ canonicalId: canonical.id }, "Incoming lead deduped into existing canonical");
      return apiSuccess({ id: canonical.id }, 200);
    }
  }

  const { data: lead, error } = await supabase
    .from("leads")
    .insert(leadPayload)
    .select()
    .single();

  if (error) {
    if (error.code === "23505") {
      // Idempotency key race
      if (idempotencyKey) {
        const { data: existing } = await supabase
          .from("leads")
          .select("*")
          .eq("tenant_id", tenantId)
          .eq("idempotency_key", idempotencyKey)
          .is("deleted_at", null)
          .single();
        if (existing) {
          log.info({ leadId: existing.id }, "Race condition — returning existing lead");
          return apiSuccess({ id: existing.id }, 200);
        }
      }
      // Email unique-index race — fold into winner
      if (normalizedEmail) {
        const { data: raceMatch } = await supabase
          .from("leads")
          .select("*")
          .eq("tenant_id", tenantId)
          .eq("normalized_email", normalizedEmail)
          .is("deleted_at", null)
          .eq("is_final", true)
          .order("created_at", { ascending: true })
          .limit(1)
          .maybeSingle();
        if (raceMatch) {
          let raceSubmissionId: string | undefined;
          try {
            raceSubmissionId = await recordSubmission(supabase, {
              tenantId,
              leadId: (raceMatch as Lead).id,
              createdVia: submissionAttribution.createdVia,
              idempotencyKey: idempotencyKey ?? null,
              email: leadPayload.email as string | null,
              normalizedEmail,
              normalizedPhone,
              rawPayload: leadPayload,
              matchedExisting: true,
            });
          } catch { /* non-fatal */ }
          const raceFormName = await resolveFormName(supabase, leadPayload.form_config_id as string | null);
          void emitSubmissionAudit(supabase, {
        userId: submissionAttribution.actorUserId,
        createdVia: submissionAttribution.createdVia,
            tenantId,
            leadId: (raceMatch as Lead).id,
            submissionId: raceSubmissionId ?? null,
            isFirst: false,
            matchedExisting: true,
            formName: raceFormName,
            ipAddress: ip,
            userAgent,
            requestId,
          });
          void touchLastActivity(supabase, { leadId: (raceMatch as Lead).id, tenantId });
          log.info({ leadId: (raceMatch as Lead).id }, "Email unique-index race — folded into existing lead");
          return apiSuccess({ id: (raceMatch as Lead).id }, 200);
        }
      }
    }
    log.error({ err: error }, "Failed to create lead");
    return apiServiceUnavailable("Failed to create lead");
  }

  log.info({ leadId: lead.id }, "Lead created");

  // Stage auto-enroll: a lead created straight into a stage starts that stage's sequences (best-effort).
  if (leadPayload.list_id) {
    await onLeadsEnteredStageSafe({ tenantId, leadIds: [lead.id], fromListId: null, toListId: leadPayload.list_id as string });
  }

  // Register the initial assignee as a collaborator (engaged-user visibility).
  if ((lead as Lead).assigned_to) {
    try {
      await addLeadCollaborator(supabase, tenantId, lead.id, (lead as Lead).assigned_to);
    } catch (err) {
      log.error({ err }, "addLeadCollaborator on create failed");
    }
  }

  // Lead-exec who checked in retains lifecycle visibility even after a counselor owns it.
  // Guard: skip when lead-exec is already the assignee (prevents duplicate; UNIQUE constraint
  // makes it idempotent anyway, but avoids the extra round-trip).
  if (
    body.intake_medium === "check_in" &&
    dashAuth?.userId &&
    dashAuth.userId !== (lead as Lead).assigned_to
  ) {
    try {
      await addLeadCollaborator(supabase, tenantId, lead.id, dashAuth.userId);
    } catch (err) {
      log.error({ err }, "addLeadCollaborator (checker) on check-in create failed");
    }
  }

  // Assign display ID for education leads (best-effort; null list_id → live → assigns).
  // Re-select display_id so the response includes the freshly-assigned ID.
  if (tenant.industry_id === "education_consultancy") {
    try {
      await assignDisplayIds({
        supabase,
        tenantId,
        industryId: tenant.industry_id,
        destinationListId: (lead as Lead).list_id ?? null,
        leadIds: [lead.id],
      });
      const { data: refreshed } = await supabase
        .from("leads")
        .select("display_id")
        .eq("id", lead.id)
        .single();
      if (refreshed?.display_id) {
        (lead as Record<string, unknown>).display_id = refreshed.display_id;
      }
    } catch (err) {
      log.error({ err }, "assignDisplayIds on create failed");
    }
  }

  // Sync origin branch membership so branch-scoped users see the lead (no-op when null)
  void syncOriginMembership(supabase, tenantId, lead.id, leadBranchId, (lead as Lead).assigned_to ?? null).catch(() => {});

  // Phone duplicate suggestions — non-fatal, never blocks ingestion
  if (createPhoneMatchIds.length > 0) {
    try {
      await recordDuplicateSuggestions(supabase, {
        tenantId,
        leadId: lead.id,
        suggestedLeadIds: createPhoneMatchIds,
        reason: "phone",
      });
    } catch { /* non-fatal */ }
  }

  // Record submission for final leads
  let newSubmissionId: string | undefined;
  if (lead.is_final) {
    try {
      newSubmissionId = await recordSubmission(supabase, {
        tenantId,
        leadId: lead.id,
        formConfigId: (lead as Lead).form_config_id ?? null,
        sessionId: (lead as Lead).session_id ?? null,
        createdVia: submissionAttribution.createdVia,
        idempotencyKey: idempotencyKey ?? null,
        firstName: (lead as Lead).first_name,
        lastName: (lead as Lead).last_name,
        email: (lead as Lead).email,
        phone: (lead as Lead).phone,
        city: (lead as Lead).city,
        country: (lead as Lead).country,
        normalizedEmail,
        normalizedPhone,
        customFields: (lead as Lead).custom_fields as Record<string, unknown>,
        fileUrls: (lead as Lead).file_urls as Record<string, unknown>,
        intakeSource: (lead as Lead).intake_source,
        intakeMedium: (lead as Lead).intake_medium,
        intakeCampaign: (lead as Lead).intake_campaign,
        entityId: (lead as Lead).entity_id,
        rawPayload: leadPayload,
        matchedExisting: false,
      });
    } catch (err) {
      log.error({ err }, "Failed to record submission");
    }
  }

  if (newSubmissionId) {
    void touchLastActivity(supabase, { leadId: lead.id, tenantId });
    void (async () => {
      const newLeadFormName = await resolveFormName(supabase, (lead as Lead).form_config_id ?? null);
      await emitSubmissionAudit(supabase, {
        userId: submissionAttribution.actorUserId,
        createdVia: submissionAttribution.createdVia,
        tenantId,
        leadId: lead.id,
        submissionId: newSubmissionId,
        isFirst: true,
        matchedExisting: false,
        formName: newLeadFormName,
        ipAddress: ip,
        userAgent,
        requestId,
      });
    })().catch(() => { /* non-fatal */ });
  }

  // Smart assignment (only when the tenant turned it on, only for a lead created unassigned). Non-blocking.
  if ((lead as Lead).is_final !== false) void requestSmartAssignment({ tenantId, leadId: lead.id, assignedTo: (lead as Lead).assigned_to });

  Promise.all([
    // lead.created audit suppressed when lead.submission was recorded (A4: combined display)
    newSubmissionId
      ? Promise.resolve()
      : createAuditLog({
          tenantId,
          userId: submissionAttribution.actorUserId,
          action: "lead.created",
          entityType: "lead",
          entityId: lead.id,
          ipAddress: ip,
          userAgent,
          requestId,
        }),
    emitEvent({
      tenantId,
      type: "lead.created",
      entityType: "lead",
      entityId: lead.id,
      payload: { session_id: lead.session_id, is_final: lead.is_final },
      requestId,
    }),
  ]);

  // Notify on final leads only (partial leads are in-progress form submissions)
  if (lead.is_final) {
    (async () => {
      try {
        const leadName = `${lead.first_name || ""} ${lead.last_name || ""}`.trim() || "A lead";
        if (lead.assigned_to) {
          await upsertThreadNotification({
            tenantId,
            userId: lead.assigned_to,
            type: NotificationTypes.LEAD_CREATED,
            title: "New lead assigned to you",
            message: leadName,
            link: `/leads/${lead.id}`,
          });
        } else {
          const adminIds = await getTenantAdminRecipients(supabase, tenantId);
          await Promise.all(
            adminIds.map((adminId) =>
              upsertThreadNotification({
                tenantId,
                userId: adminId,
                type: NotificationTypes.LEAD_CREATED,
                title: "New lead",
                message: leadName,
                link: `/leads/${lead.id}`,
              })
            )
          );
        }
      } catch (err) {
        log.error({ err }, "Failed to create lead.created notification");
      }
    })();
  }

  if (lead.is_final) {
    void processEmailForwardRules({
      tenantId,
      lead: lead as Lead,
      newStageId: resolved.stageId,
    }).catch((err) => log.error({ err }, "Email rule on create failed"));

    // Email every Owner/Admin that a new lead landed in the New Lead (intake) stage. This block only runs for a
    // brand-new insert (update / merge / race-lost paths returned earlier); a lead created into another stage is
    // skipped inside the event, and the ledger makes a repeat harmless. Never blocks lead creation.
    void dispatchNotificationEmail(newLeadEvent, {
      tenantId,
      leadId: lead.id,
      firstName: (lead as Lead).first_name,
      lastName: (lead as Lead).last_name,
      email: (lead as Lead).email,
      phone: (lead as Lead).phone,
      source: (formConfig as FormConfig | null)?.name || (lead as Lead).intake_source || (dashAuth ? "Manual" : "API"),
      intakeSource: (lead as Lead).intake_source,
      intakeMedium: (lead as Lead).intake_medium,
      intakeCampaign: (lead as Lead).intake_campaign,
      answers: (() => {
        try {
          return buildLeadAnswerRows((formConfig as FormConfig | null) ?? null, lead as unknown as Record<string, unknown>);
        } catch {
          return [];
        }
      })(),
      listId: (lead as Lead).list_id ?? null,
      isFinal: true,
    }).catch(() => {});

    if (formConfig) {
      void processFormAutoresponder(
        formConfig as FormConfig,
        lead as Lead,
        { isResubmission: false, tenant: { name: tenant.name } }
      ).catch(() => {});
      void processFormSmsAutoresponder(
        formConfig as FormConfig,
        lead as Lead,
        { isResubmission: false }
      ).catch(() => {});
    }

    // Record affiliate conversion when ref_code is present (Admizz affiliate leads)
    const leadRefCode = (lead as Lead).ref_code ?? null;
    if (leadRefCode && tenant.industry_id === "education_consultancy") {
      void supabase
        .rpc("record_affiliate_conversion", {
          p_lead_id: lead.id,
          p_ref_code: leadRefCode,
          p_form_source: (lead as Lead).form_source ?? null,
        })
        .then(({ error: rpcErr }) => {
          if (rpcErr) log.error({ err: rpcErr, leadId: lead.id }, "record_affiliate_conversion failed");
        });
    }
  }

  return apiSuccess(lead, 201);
}
