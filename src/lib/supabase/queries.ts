import { maskAlerts, maskChatCards, maskTaskLeadNames } from "@/lib/inbox/contact-privacy";
import { cache } from "react";
import { createClient, createServiceClient, getCachedUser } from "./server";
import { scopedClientForTenant } from "./scoped";
import type { Lead, LeadList, LeadNote, LeadChecklist, Tenant, FormConfig, PipelineStage, Pipeline, PipelineWithCounts, TaskStatus, TaskPriority, Branch, ImportSourceReconciliationRow } from "@/types/database";
import { resolvePermissions, isInboxBlockedByBranch, type BranchInboxRow, normalizeRole, positionPermissionsFromEmbed, type ResolvedPermissions, type PositionPermissions } from "@/lib/api/permissions";
import { resolveEntitlements, type Entitlements } from "@/lib/api/entitlements";
import { branchMemberIds, getLeadMembership } from "@/lib/leads/branch-membership";
import { isLeadCollaborator } from "@/lib/leads/collaborators";
import type { LeadSubmissionSnapshot } from "@/lib/leads/submission-history";
import { visibleLeadsBase } from "@/lib/leads/visibility-query";
import { resolveLeadsSort, LEADS_V2_DEFAULT_SORT } from "@/lib/leads/default-sort";
import { leadFields } from "@/lib/filters/registry/leads";
import type { CompileCtx } from "@/lib/filters/types";

// EDGEX-250: cache() dedupes this to one lookup per server render, so the dashboard layout + the page share it (same as getCachedUser).
export const getCurrentUserTenant = cache(async (): Promise<{
  tenant: Tenant;
  role: string;
  userId: string;
  positionId: string | null;
  positionName: string | null;
  positionSlug: string | null;
  permissions: ResolvedPermissions;
  entitlements: Entitlements;
  branchId: string | null;
} | null> => {
  // Service client: runs pre-tenant (this IS how we resolve the tenant), so
  // there is no tenant_id to auto-scope by — the explicit .eq("user_id", ...)
  // below is the only filter and is already correct (Phase A §2a canonical example).
  const supabase = await createServiceClient();
  const user = await getCachedUser();
  if (!user) return null;

  const { data: membership } = await supabase
    .from("tenant_users")
    .select("tenant_id, role, position_id, branch_id, suspended_at, positions(permissions, name, slug), tenants(*, branches!branches_tenant_id_fkey(id, inbox_enabled))")
    .eq("user_id", user.id)
    .single();

  if (!membership) return null;
  // A suspended member (migration 220) is treated identically to "no
  // membership" — same fail-closed shape as buildUserAuthContext() in
  // src/lib/api/auth.ts (the API-route enforcement point). This is the
  // SEPARATE Server Component path every dashboard page/layout calls
  // directly instead of going through authenticateRequest(), so both need
  // the same check or a suspended user still gets the full dashboard here.
  if ((membership as { suspended_at?: string | null }).suspended_at) return null;

  const tenant = Array.isArray(membership.tenants)
    ? membership.tenants[0] ?? null
    : membership.tenants;

  if (!tenant) return null;

  const positionEmbed = Array.isArray(membership.positions)
    ? membership.positions[0] ?? null
    : membership.positions;
  const normalizedRole = normalizeRole(membership.role as string);
  // EDGEX-306: the branch rows are only for the permission; they don't travel on the tenant object to the browser.
  const { branches: inboxBranches, ...tenantRow } = tenant as Tenant & { branches?: BranchInboxRow[] };
  const permissions = resolvePermissions(
    normalizedRole,
    (positionEmbed?.permissions ?? null) as PositionPermissions | null,
    isInboxBlockedByBranch((membership.branch_id as string | null) ?? null, inboxBranches),
  );

  return {
    tenant: tenantRow as Tenant,
    role: normalizedRole,
    userId: user.id,
    positionId: (membership.position_id as string | null) ?? null,
    positionName: (positionEmbed?.name ?? null) as string | null,
    positionSlug: (positionEmbed?.slug ?? null) as string | null,
    permissions,
    entitlements: resolveEntitlements(tenantRow as Tenant),
    branchId: (membership.branch_id as string | null) ?? null,
  };
});

export async function getLeadListsByTenant(tenantId: string): Promise<LeadList[]> {
  const supabase = await createServiceClient();
  const { data, error } = await supabase
    .from("lead_lists")
    .select("*")
    .eq("tenant_id", tenantId)
    .order("sort_order", { ascending: true });
  if (error) throw error;
  return (data as LeadList[]) || [];
}

export async function getLeads(
  tenantId: string,
  scope?: {
    restrictToSelf?: boolean;
    userId?: string;
    pipelineIds?: string[] | null;
    limit?: number;
    branchId?: string | null;
    userBranchId?: string | null;
    crossBranchPoolListSlug?: string | null;
    listId?: string | null;
    /** Funnel-wide view: leads whose list_id is any of the funnel's stage-lists. */
    listIds?: string[] | null;
    excludeListIds?: string[];
    onlyDeleted?: boolean;
    excludeOtherType?: boolean;
  }
): Promise<Lead[]> {
  const userClient = await createClient(); // RLS-context client — leads_visible_to_user() needs a real auth.uid()
  const serviceClient = await createServiceClient();

  // Shared filter chain applied on top of whichever base the caller resolves to (the
  // visibility-scoped RPC, or the plain assigned-only fallback below) so both stay
  // in lockstep — a stable sort + every non-visibility filter, identical either way.
  const applyFilters = (q: ReturnType<typeof visibleLeadsBase>) => {
    q = q
      .is("converted_at", null)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false });

    // Recycle bin: show soft-deleted leads; otherwise hide them (default).
    if (scope?.onlyDeleted) {
      q = q.not("deleted_at", "is", null);
    } else {
      q = q.is("deleted_at", null);
    }

    if (scope?.pipelineIds) q = q.in("pipeline_id", scope.pipelineIds);

    // Exclude "other" type contacts from funnel views — they're walk-in visitors only
    if (scope?.excludeOtherType) q = q.not("tags", "cs", '{"other"}');

    // List filters don't apply to the recycle bin (it spans all lists).
    if (!scope?.onlyDeleted) {
      if (scope?.listId) {
        q = q.eq("list_id", scope.listId);
      } else if (scope?.listIds && scope.listIds.length > 0) {
        q = q.in("list_id", scope.listIds);
      } else if (scope?.excludeListIds && scope.excludeListIds.length > 0) {
        // Master view for education: show leads not in any archive list (NULL list_id is included)
        q = q.or(`list_id.is.null,list_id.not.in.(${scope.excludeListIds.join(",")})`);
      }
    }

    return q;
  };

  // Base query is visibility-scoped via leads_visible_to_user() (own/branch, uncapped —
  // migration 179) or the plain unrestricted select (owner/admin, unchanged).
  const buildQuery = () => applyFilters(visibleLeadsBase({ user: userClient, service: serviceClient }, tenantId, scope));

  // Own-scope fallback: a plain assigned-only query, bypassing the visibility RPC
  // entirely. Restores the pre-migration-179 safety net — if the RPC ever errors
  // (bad param, transient DB error), a counselor's directly-assigned leads must
  // still render instead of the page going blank.
  const buildFallbackQuery = () =>
    applyFilters(serviceClient.from("leads").select("*").eq("tenant_id", tenantId).eq("assigned_to", scope!.userId!));

  // TEMPORARY: loads the whole list into the client; proper server-side pagination is the real roadmap fix.
  // PostgREST caps each response at max-rows=1000, so .limit() alone can't exceed that. We page in CHUNK-sized
  // slices via .range() and concatenate until a short page or the caller's ceiling (scope.limit) is reached.
  const CHUNK = 1000;
  const max = scope?.limit ?? 1000;

  // Page through every range with a FIXED query builder. Returns null on any page error
  // so the caller can cleanly retry the WHOLE query with a narrower filter — avoiding
  // mid-stream offset drift (partial-then-narrowed results would silently drop rows).
  const fetchPaged = async (build: () => ReturnType<typeof applyFilters>): Promise<Lead[] | null> => {
    const acc: Lead[] = [];
    for (let from = 0; from < max; from += CHUNK) {
      const to = Math.min(from + CHUNK, max) - 1;
      const { data, error } = await build().range(from, to);
      if (error) {
        console.error("[getLeads] leads query page failed", { tenantId, listId: scope?.listId, from, error });
        return null;
      }
      acc.push(...((data ?? []) as Lead[]));
      if (!data || data.length < CHUNK) break;
    }
    return acc;
  };

  let result = await fetchPaged(buildQuery);
  // Defensive: if the own-scope visibility-RPC query failed, retry assigned-only
  // (from offset 0) so a user's own leads never vanish behind an RPC failure.
  if (result === null && scope?.restrictToSelf && scope.userId) {
    console.error("[getLeads] own-scope visibility query failed; retrying assigned-only", {
      tenantId, userId: scope.userId,
    });
    result = await fetchPaged(buildFallbackQuery);
  }
  return result ?? [];
}

export interface LeadUtmRow {
  id: string;
  intake_source: string | null;
  intake_medium: string | null;
  intake_campaign: string | null;
  created_at: string;
}

/**
 * Narrow, uncapped projection for the UTM Attribution widget (UtmAnalyticsSection) —
 * NOT a getLeads() call. That component does client-side interactive cross-filtering
 * across 3 dimensions (source/medium/campaign) plus a date range, which a flat
 * per-field aggregate cannot support (selecting "Google" under Source must re-count
 * Medium/Campaign among only the matching rows) and which risks unbounded result
 * cardinality if computed as a (source, medium, campaign, day) SQL GROUP BY instead
 * (auto-generated per-lead campaign tags could make the combo count scale with lead
 * count, defeating the point). Fetching only 5 narrow columns for every visible lead,
 * uncapped, preserves that UX exactly while fixing the actual defect (truncation at
 * the old `?? 1000` default) — see docs/DASHBOARD-AGGREGATES-BRIEF.md's report for the
 * round-trip-count tradeoff this accepts (chunked, same as getLeads(), NOT the single
 * round-trip the other dashboard widgets get from lead_aggregates()).
 */
export async function getLeadUtmRows(
  tenantId: string,
  scope?: {
    restrictToSelf?: boolean;
    userId?: string;
    pipelineIds?: string[] | null;
    branchId?: string | null;
    userBranchId?: string | null;
    crossBranchPoolListSlug?: string | null;
  },
): Promise<LeadUtmRow[]> {
  const userClient = await createClient(); // RLS-context client — leads_visible_to_user() needs a real auth.uid()
  const serviceClient = await createServiceClient();

  const applyFilters = (q: ReturnType<typeof visibleLeadsBase>) => {
    q = q.is("converted_at", null).is("deleted_at", null).order("created_at", { ascending: false }).order("id", { ascending: false });
    if (scope?.pipelineIds) q = q.in("pipeline_id", scope.pipelineIds);
    return q;
  };

  const buildQuery = () =>
    applyFilters(
      visibleLeadsBase({ user: userClient, service: serviceClient }, tenantId, scope).select("id,intake_source,intake_medium,intake_campaign,created_at"),
    );
  const buildFallbackQuery = () =>
    applyFilters(
      serviceClient
        .from("leads")
        .select("id,intake_source,intake_medium,intake_campaign,created_at")
        .eq("tenant_id", tenantId)
        .eq("assigned_to", scope!.userId!),
    );

  const CHUNK = 1000;
  const fetchPaged = async (build: () => ReturnType<typeof applyFilters>): Promise<LeadUtmRow[] | null> => {
    const acc: LeadUtmRow[] = [];
    for (let from = 0; ; from += CHUNK) {
      const { data, error } = await build().range(from, from + CHUNK - 1);
      if (error) {
        console.error("[getLeadUtmRows] leads query page failed", { tenantId, from, error });
        return null;
      }
      acc.push(...((data ?? []) as unknown as LeadUtmRow[]));
      if (!data || data.length < CHUNK) break;
    }
    return acc;
  };

  let result = await fetchPaged(buildQuery);
  if (result === null && scope?.restrictToSelf && scope.userId) {
    console.error("[getLeadUtmRows] own-scope visibility query failed; retrying assigned-only", {
      tenantId, userId: scope.userId,
    });
    result = await fetchPaged(buildFallbackQuery);
  }
  return result ?? [];
}

/**
 * Server-paginated sibling of getLeads(), for /leads's first-page SSR render
 * (LEADS-SERVER-PAGINATION-BRIEF §2) — a single .range() page + exact count instead
 * of getLeads()'s "chunk-fetch up to `limit` rows" pattern. Deliberately NOT a
 * refactor of getLeads() itself (kept byte-for-byte unchanged): getLeads() has four
 * other callers (home/pipeline/dashboard/insights pages) outside this PR's scope,
 * and touching its shared filter closure risks all of them. The filter semantics
 * here are copied to match getLeads()'s applyFilters exactly, not reimplemented.
 */
export async function getLeadsPage(
  tenantId: string,
  scope: {
    restrictToSelf?: boolean;
    userId?: string;
    pipelineIds?: string[] | null;
    branchId?: string | null;
    userBranchId?: string | null;
    crossBranchPoolListSlug?: string | null;
    listId?: string | null;
    listIds?: string[] | null;
    excludeListIds?: string[];
    onlyDeleted?: boolean;
    excludeOtherType?: boolean;
    /** Kanban column identity (KANBAN-PAGINATION-BRIEF §3.1) — a stage's `status`
     * slug within `listId`. Ignored for the recycle bin, same as the list filters. */
    status?: string | null;
    /** Pipeline-board column identity (pipeline-column-pagination Phase 2) — the exact
     * stage_id, unlike `status` above which is only a slug comparison. Used by the
     * classic (no lead-lists) single-pipeline Kanban board, whose columns are stages
     * of ONE pipeline rather than statuses within one list. Ignored for the recycle
     * bin, same as `status`/the list filters. */
    stageId?: string | null;
  } | undefined,
  page: number,
  pageSize: number,
  /** skipCount: true avoids the exact-count query when the caller already has the
   * total from lead_aggregates (KANBAN-PAGINATION-BRIEF §2b) — used for per-column
   * Kanban first pages, where an exact count per column would be N extra round
   * trips the aggregate already made unnecessary. Returned `total` is -1 then. */
  opts?: {
    skipCount?: boolean;
    /** EDGEX-122: order by the v2 table's default sort (LEADS_V2_DEFAULT_SORT, mapped through
     * the same registry sortColumns/sortNullsFirst as GET /api/v1/leads) instead of the
     * legacy created_at desc. Omitted = legacy order, unchanged. */
    v2DefaultSort?: boolean;
  },
): Promise<{ leads: Lead[]; total: number }> {
  const userClient = await createClient(); // RLS-context client — leads_visible_to_user() needs a real auth.uid()
  const serviceClient = await createServiceClient();
  const wantCount = !opts?.skipCount;
  const v2Sort = opts?.v2DefaultSort
    ? resolveLeadsSort(
        // leadFields ignores ctx today (see its `void ctx`); sort columns do not depend on it.
        leadFields({} as CompileCtx),
        LEADS_V2_DEFAULT_SORT.key,
        LEADS_V2_DEFAULT_SORT.direction,
      )
    : null;

  const applyFilters = (q: ReturnType<typeof visibleLeadsBase>) => {
    q = q.is("converted_at", null);
    if (v2Sort) {
      for (const col of v2Sort.columns) q = q.order(col, { ascending: v2Sort.ascending, nullsFirst: v2Sort.nullsFirst });
    } else {
      q = q.order("created_at", { ascending: false });
    }
    q = q.order("id", { ascending: false });

    if (scope?.onlyDeleted) {
      q = q.not("deleted_at", "is", null);
    } else {
      q = q.is("deleted_at", null);
    }

    if (scope?.pipelineIds) q = q.in("pipeline_id", scope.pipelineIds);
    if (scope?.excludeOtherType) q = q.not("tags", "cs", '{"other"}');

    if (!scope?.onlyDeleted) {
      if (scope?.listId) {
        q = q.eq("list_id", scope.listId);
      } else if (scope?.listIds && scope.listIds.length > 0) {
        q = q.in("list_id", scope.listIds);
      } else if (scope?.excludeListIds && scope.excludeListIds.length > 0) {
        q = q.or(`list_id.is.null,list_id.not.in.(${scope.excludeListIds.join(",")})`);
      }
      if (scope?.status) q = q.eq("status", scope.status);
      if (scope?.stageId) q = q.eq("stage_id", scope.stageId);
    }

    return q;
  };

  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;
  const countOpts = wantCount ? ({ count: "exact" } as const) : {};

  const buildQuery = () => applyFilters(visibleLeadsBase({ user: userClient, service: serviceClient }, tenantId, scope, countOpts));
  const buildFallbackQuery = () =>
    applyFilters(
      serviceClient.from("leads").select("*", countOpts).eq("tenant_id", tenantId).eq("assigned_to", scope!.userId!),
    );

  let { data, error, count } = await buildQuery().range(from, to);
  if (error && scope?.restrictToSelf && scope.userId) {
    console.error("[getLeadsPage] own-scope visibility query failed; retrying assigned-only", {
      tenantId, userId: scope.userId,
    });
    ({ data, error, count } = await buildFallbackQuery().range(from, to));
  }
  if (error) {
    console.error("[getLeadsPage] leads query failed", { tenantId, listId: scope?.listId, error });
    return { leads: [], total: 0 };
  }
  return { leads: (data ?? []) as Lead[], total: wantCount ? (count ?? 0) : -1 };
}

/**
 * it_agency Sales Leads "no next task" signal — which of the given leads have at
 * least one open (todo/in_progress) task. Structure only: no automated alerting yet.
 */
export async function getOpenTaskLeadIds(tenantId: string, leadIds: string[]): Promise<Set<string>> {
  if (leadIds.length === 0) return new Set();
  const supabase = await createServiceClient();
  const openIds = new Set<string>();
  const CHUNK = 200; // keep the .in() filter well under undici's 16KB URL cap
  for (let i = 0; i < leadIds.length; i += CHUNK) {
    const chunk = leadIds.slice(i, i + CHUNK);
    const { data, error } = await supabase
      .from("tasks")
      .select("lead_id")
      .eq("tenant_id", tenantId)
      .in("lead_id", chunk)
      .in("status", ["todo", "in_progress"]);
    if (error) throw error;
    for (const row of data ?? []) {
      const lid = (row as { lead_id: string | null }).lead_id;
      if (lid) openIds.add(lid);
    }
  }
  return openIds;
}

/**
 * Batched lead_checklists rollup for Kanban cards (PIPELINE-CARD-REDESIGN) — one
 * chunked query per page load instead of a per-card fetch. Mirrors the CHUNK-200
 * pattern in getOpenTaskLeadIds above (undici's 16KB .in() URL cap).
 */
export async function getChecklistCounts(
  tenantId: string,
  leadIds: string[],
): Promise<Record<string, { total: number; completed: number }>> {
  const counts: Record<string, { total: number; completed: number }> = {};
  if (leadIds.length === 0) return counts;
  const supabase = await createServiceClient();
  const CHUNK = 200;
  for (let i = 0; i < leadIds.length; i += CHUNK) {
    const chunk = leadIds.slice(i, i + CHUNK);
    const { data, error } = await supabase
      .from("lead_checklists")
      .select("lead_id, is_completed")
      .eq("tenant_id", tenantId)
      .in("lead_id", chunk);
    if (error) throw error;
    for (const row of (data ?? []) as { lead_id: string; is_completed: boolean }[]) {
      const entry = counts[row.lead_id] ?? { total: 0, completed: 0 };
      entry.total += 1;
      if (row.is_completed) entry.completed += 1;
      counts[row.lead_id] = entry;
    }
  }
  return counts;
}

/**
 * Batched tasks rollup for Kanban cards (PIPELINE-CARD-REDESIGN) — same chunked
 * shape as getChecklistCounts, but over the universal `tasks` table (lead_id,
 * status: todo/in_progress/done — migration 110's task-assignment feature), not
 * lead_checklists. Distinct concept from a checklist: tasks are the universal
 * task-assignment feature shared with deals/projects.
 */
export async function getTaskCounts(
  tenantId: string,
  leadIds: string[],
): Promise<Record<string, { total: number; completed: number }>> {
  const counts: Record<string, { total: number; completed: number }> = {};
  if (leadIds.length === 0) return counts;
  const supabase = await createServiceClient();
  const CHUNK = 200;
  for (let i = 0; i < leadIds.length; i += CHUNK) {
    const chunk = leadIds.slice(i, i + CHUNK);
    const { data, error } = await supabase
      .from("tasks")
      .select("lead_id, status")
      .eq("tenant_id", tenantId)
      .in("lead_id", chunk);
    if (error) throw error;
    for (const row of (data ?? []) as { lead_id: string; status: string }[]) {
      const entry = counts[row.lead_id] ?? { total: 0, completed: 0 };
      entry.total += 1;
      if (row.status === "done") entry.completed += 1;
      counts[row.lead_id] = entry;
    }
  }
  return counts;
}

export async function getLead(
  leadId: string,
  tenantId: string,
  scope?: { restrictToSelf?: boolean; userId?: string; pipelineIds?: string[] | null; branchId?: string | null }
): Promise<Lead | null> {
  const supabase = await createServiceClient();
  const { data, error } = await supabase
    .from("leads")
    .select("*")
    .eq("id", leadId)
    .eq("tenant_id", tenantId)
    .is("deleted_at", null)
    .single();

  if (error) return null;

  // Membership-based scoping (fixes the prior gap where branchId was never checked in SSR).
  if (scope && (scope.restrictToSelf || scope.branchId)) {
    const membership = await getLeadMembership(supabase, tenantId, leadId);
    if (scope.restrictToSelf && scope.userId) {
      const isAssignee = membership.some((m) => m.assigned_to === scope.userId) || data?.assigned_to === scope.userId;
      // Collaborators (anyone ever assigned) keep view access after reassignment / list moves.
      const isCollab = isAssignee || (await isLeadCollaborator(supabase, tenantId, leadId, scope.userId));
      if (!isCollab) return null;
    }
    if (scope.branchId) {
      const memberIds = await branchMemberIds(supabase, tenantId, scope.branchId);
      // In-branch via the lead_branches roster, a direct branch_id, or a
      // branch-member assignee. Mirrors requireLeadBranchAccess / requireLeadAccess
      // and the getLeads list scope so the detail page matches the list — a lead a
      // branch manager sees in their list must open, not 404.
      const branchOk =
        membership.some((m) => m.branch_id === scope.branchId) ||
        data.branch_id === scope.branchId ||
        (data.assigned_to !== null && memberIds.includes(data.assigned_to));
      if (!branchOk) return null;
    }
  }

  // If pipeline access is restricted and this lead's pipeline isn't allowed, hide it.
  if (scope?.pipelineIds && data?.pipeline_id && !scope.pipelineIds.includes(data.pipeline_id)) {
    return null;
  }
  return data as Lead;
}

// lead_notes has no tenant_id column (its RLS policy joins through leads instead —
// see migration 001) — the tenantId param + `leads!inner(tenant_id)` embed filter
// below reproduce that same tenant check explicitly, since a service client bypasses
// RLS (Phase A §2a: no explicit filter here would mean this becomes a cross-tenant
// read for any caller-supplied leadId).
export async function getLeadNotes(leadId: string, tenantId: string): Promise<LeadNote[]> {
  const supabase = await createServiceClient();
  const { data, error } = await supabase
    .from("lead_notes")
    .select("*, leads!inner(tenant_id)")
    .eq("lead_id", leadId)
    .eq("leads.tenant_id", tenantId)
    .order("created_at", { ascending: false });

  if (error) throw error;
  return ((data ?? []) as unknown as (LeadNote & { leads: unknown })[]).map(
    ({ leads: _leads, ...note }) => note as LeadNote,
  );
}

export async function getFormConfigByTenantSlug(
  slug: string,
  formSlug?: string
): Promise<{ formConfig: FormConfig; tenant: Tenant } | null> {
  // Use service client (no cookies) so form pages can be statically generated
  const supabase = await createServiceClient();

  // Only select columns needed by PublicForm component
  const { data: tenant } = await supabase
    .from("tenants")
    .select("id, name, slug, primary_color, industry_id")
    .eq("slug", slug)
    .single();

  if (!tenant) return null;

  let query = supabase
    .from("form_configs")
    .select("id, tenant_id, slug, steps, branding, redirect_url, attribution")
    .eq("tenant_id", tenant.id)
    .eq("is_active", true);

  if (formSlug) {
    query = query.eq("slug", formSlug);
  }

  // If no formSlug, get the first active form (backwards compat)
  const { data: formConfig } = await query.order("created_at", { ascending: true }).limit(1).single();

  if (!formConfig) return null;

  return {
    formConfig: formConfig as FormConfig,
    tenant: tenant as Tenant,
  };
}

export async function getFormConfigsForTenant(
  tenantId: string
): Promise<FormConfig[]> {
  const supabase = await createServiceClient();

  const { data, error } = await supabase
    .from("form_configs")
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("is_active", true)
    .order("created_at", { ascending: true });

  if (error) throw error;
  return (data as FormConfig[]) || [];
}

export async function getPipelineStages(
  tenantId: string,
  pipelineId?: string
): Promise<PipelineStage[]> {
  const supabase = await createServiceClient();
  let query = supabase
    .from("pipeline_stages")
    .select("*")
    .eq("tenant_id", tenantId);

  if (pipelineId) {
    query = query.eq("pipeline_id", pipelineId);
  }

  const { data, error } = await query.order("position", { ascending: true });

  if (error) throw error;
  return (data as PipelineStage[]) || [];
}

export async function getPipelines(tenantId: string): Promise<PipelineWithCounts[]> {
  const supabase = await createServiceClient();

  const { data: pipelines, error } = await supabase
    .from("pipelines")
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("is_active", true)
    .is("list_id", null)
    .order("position", { ascending: true });

  if (error) throw error;

  // Get stage counts per pipeline
  const { data: stageCounts } = await supabase
    .from("pipeline_stages")
    .select("pipeline_id")
    .eq("tenant_id", tenantId);

  // Get lead counts per pipeline
  const { data: leadCounts } = await supabase
    .from("leads")
    .select("pipeline_id")
    .eq("tenant_id", tenantId)
    .is("deleted_at", null)
    .is("converted_at", null);

  // Aggregate counts
  const stageCountMap = new Map<string, number>();
  const leadCountMap = new Map<string, number>();

  for (const s of stageCounts || []) {
    stageCountMap.set(s.pipeline_id, (stageCountMap.get(s.pipeline_id) || 0) + 1);
  }

  for (const l of leadCounts || []) {
    if (l.pipeline_id) {
      leadCountMap.set(l.pipeline_id, (leadCountMap.get(l.pipeline_id) || 0) + 1);
    }
  }

  return (pipelines || []).map((p) => ({
    ...p,
    stage_count: stageCountMap.get(p.id) || 0,
    lead_count: leadCountMap.get(p.id) || 0,
  })) as PipelineWithCounts[];
}

export async function getListPipeline(
  listId: string,
  tenantId: string,
): Promise<{ pipeline: Pipeline; stages: PipelineStage[] } | null> {
  const supabase = await createServiceClient();

  const { data: list } = await supabase
    .from("lead_lists")
    .select("pipeline_id")
    .eq("id", listId)
    .eq("tenant_id", tenantId)
    .single();

  if (!list?.pipeline_id) return null;

  const [{ data: pipeline }, { data: stages }] = await Promise.all([
    // Explicit tenant_id filter added here (Phase A §2a) — this lookup previously
    // relied on RLS alone; list.pipeline_id is already tenant-verified via the
    // lead_lists row above, but the filter is added for defense in depth now that
    // RLS is no longer the only thing standing between this query and another tenant.
    supabase.from("pipelines").select("*").eq("id", list.pipeline_id).eq("tenant_id", tenantId).single(),
    supabase
      .from("pipeline_stages")
      .select("*")
      .eq("pipeline_id", list.pipeline_id)
      .eq("tenant_id", tenantId)
      .order("position", { ascending: true }),
  ]);

  if (!pipeline) return null;
  return { pipeline: pipeline as Pipeline, stages: (stages || []) as PipelineStage[] };
}

export async function getDefaultPipeline(tenantId: string): Promise<Pipeline | null> {
  const supabase = await createServiceClient();

  const { data, error } = await supabase
    .from("pipelines")
    .select("*")
    .eq("tenant_id", tenantId)
    .eq("is_default", true)
    .single();

  if (error) return null;
  return data as Pipeline;
}

function resolveDisplayName(email: string, meta?: Record<string, unknown> | null): string {
  const raw = ((meta?.name ?? meta?.full_name ?? "") as string).trim();
  if (!raw || raw.toLowerCase() === email.toLowerCase()) {
    return email.split("@")[0];
  }
  return raw;
}

export interface TeamMember {
  id: string;
  user_id: string;
  role: string;
  email: string;
  name: string;
  branch_id: string | null;
  created_at: string;
  /** Position-derived: can this member act on (be assigned) leads? Drives assignee dropdowns. */
  canEditLeads: boolean;
  /** Slug of the member's current position (null if no position assigned). */
  position_slug: string | null;
  /** Display name of the member's current position (null if no position assigned). */
  position_name: string | null;
}

export async function getTeamMembers(tenantId: string): Promise<TeamMember[]> {
  const supabase = await createServiceClient();
  const { data: members, error } = await supabase
    .from("tenant_users")
    .select("id, user_id, role, branch_id, created_at, position_id, positions(permissions, name, slug)")
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: true });

  if (error) throw error;

  // Race listUsers against a 7s deadline — it has no built-in timeout, so a slow GoTrue
  // response can stall the entire page indefinitely. Map-miss fallback below returns "Unknown".
  const TIMEOUT_MS = 7_000;
  let authData: Awaited<ReturnType<typeof supabase.auth.admin.listUsers>>["data"] | null = null;
  try {
    const timeoutPromise = new Promise<null>((resolve) =>
      setTimeout(() => resolve(null), TIMEOUT_MS)
    );
    const result = await Promise.race([
      supabase.auth.admin.listUsers().then((r) => r.data),
      timeoutPromise,
    ]);
    authData = result;
    if (!result) {
      console.error("[getTeamMembers] auth.admin.listUsers() timed out after", TIMEOUT_MS, "ms — members will show as Unknown");
    }
  } catch (listErr) {
    console.error("[getTeamMembers] auth.admin.listUsers() failed — members will show as Unknown", listErr);
  }
  const userMap = new Map<string, { email: string; name: string }>();
  for (const u of authData?.users || []) {
    const email = u.email || "";
    const meta = u.user_metadata as Record<string, unknown> | undefined;
    userMap.set(u.id, { email, name: resolveDisplayName(email, meta) });
  }

  return (members || []).map((m) => {
    const user = userMap.get(m.user_id) ?? { email: "Unknown", name: "Unknown" };
    // Resolve position → permissions to decide assignability (position is the source of truth,
    // not the legacy `role`).
    const normalizedRole = normalizeRole(m.role as string);
    const { canEditLeads } = resolvePermissions(
      normalizedRole,
      positionPermissionsFromEmbed(m.positions),
    );
    const posEmbed = Array.isArray(m.positions) ? (m.positions[0] ?? null) : m.positions;
    return {
      id: m.id,
      user_id: m.user_id,
      role: normalizedRole,
      email: user.email,
      name: user.name,
      branch_id: (m.branch_id as string | null) ?? null,
      created_at: m.created_at,
      canEditLeads,
      position_slug: (posEmbed as { slug?: string; name?: string } | null)?.slug ?? null,
      position_name: (posEmbed as { slug?: string; name?: string } | null)?.name ?? null,
    };
  });
}

export async function getBranches(tenantId: string): Promise<Branch[]> {
  const supabase = await createServiceClient();
  const { data } = await supabase
    .from("branches")
    .select("*")
    .eq("tenant_id", tenantId)
    .order("sort_order", { ascending: true });
  return (data as Branch[]) ?? [];
}

export async function getBranchIds(tenantId: string): Promise<string[]> {
  const supabase = await createServiceClient();
  const { data } = await supabase.from("branches").select("id").eq("tenant_id", tenantId);
  return (data ?? []).map((b) => b.id as string);
}

export async function getLeadChecklists(leadId: string, tenantId: string): Promise<LeadChecklist[]> {
  const supabase = await createServiceClient();
  const { data, error } = await supabase
    .from("lead_checklists")
    .select("*")
    .eq("lead_id", leadId)
    .eq("tenant_id", tenantId)
    .order("position", { ascending: true });

  if (error) throw error;
  return (data as LeadChecklist[]) || [];
}

export interface LeadActivity {
  id: string;
  action: string;
  entity_type: string;
  changes: Record<string, { old: unknown; new: unknown }>;
  user_id: string | null;
  created_at: string;
}

export async function getLeadActivity(leadId: string, tenantId: string): Promise<LeadActivity[]> {
  const supabase = await createServiceClient();
  // The whole history (EDGEX-324): the oldest rows say who added the lead. The database returns 1,000 rows at most.
  const rows: LeadActivity[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("audit_logs")
      .select("id, action, entity_type, changes, user_id, created_at")
      .eq("tenant_id", tenantId)
      .eq("entity_id", leadId)
      .eq("entity_type", "lead")
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, from + 999);

    if (error) throw error;
    rows.push(...((data as LeadActivity[]) ?? []));
    if ((data?.length ?? 0) < 1000) return rows;
  }
}

// Every raw form submission this lead has ever made, oldest first — the source
// of truth for "what distinct answers has this person given across repeat
// submissions" (see src/lib/leads/submission-history.ts).
export async function getLeadSubmissionHistory(
  leadId: string,
  tenantId: string
): Promise<LeadSubmissionSnapshot[]> {
  const supabase = await createServiceClient();
  const { data, error } = await supabase
    .from("lead_submissions")
    .select("id, form_config_id, created_at, first_name, last_name, email, phone, city, country, custom_fields, raw_payload")
    .eq("lead_id", leadId)
    .eq("tenant_id", tenantId)
    .order("created_at", { ascending: true });

  if (error) throw error;
  const rows = (data as LeadSubmissionSnapshot[]) || [];

  const formIds = [...new Set(rows.map((r) => r.form_config_id).filter((id): id is string => !!id))];
  // A separate query, not an embed. A failure here only costs the form's labels, never the lead page.
  const { data: forms } = formIds.length
    ? await supabase.from("form_configs").select("id, name, steps").eq("tenant_id", tenantId).in("id", formIds)
    : { data: [] };
  const byId = new Map((forms ?? []).map((f) => [f.id as string, { name: f.name, steps: f.steps } as LeadSubmissionSnapshot["form"]]));
  return rows.map((r) => {
    const form = byId.get(r.form_config_id ?? "") ?? null;
    // These rows reach the browser: keep only the raw keys the form asks, never the rest of the posted body.
    const asked = new Set((form?.steps ?? []).flatMap((s) => s?.fields ?? []).map((f) => f?.name));
    const raw = form && r.raw_payload ? Object.fromEntries(Object.entries(r.raw_payload).filter(([k]) => asked.has(k))) : null;
    return { ...r, raw_payload: raw, form };
  });
}

// The form a lead came in through, for labelling its answers when it has no saved submission. A failure only costs the labels.
export async function getLeadForm(formConfigId: string, tenantId: string): Promise<LeadSubmissionSnapshot["form"]> {
  const supabase = await createServiceClient();
  const { data } = await supabase.from("form_configs").select("name, steps").eq("id", formConfigId).eq("tenant_id", tenantId).maybeSingle();
  return (data as LeadSubmissionSnapshot["form"]) ?? null;
}

export async function getApplicationActivity(applicationId: string, tenantId: string): Promise<LeadActivity[]> {
  const supabase = await createServiceClient();
  const [logsResult, notesResult] = await Promise.all([
    supabase
      .from("audit_logs")
      .select("id, action, entity_type, changes, user_id, created_at")
      .eq("tenant_id", tenantId)
      .eq("entity_id", applicationId)
      .eq("entity_type", "application")
      .order("created_at", { ascending: false })
      .limit(50),
    // Notes added via the application's own Notes tab (application_notes) don't
    // generate audit_logs rows — merge them in here so the Activity tab reflects
    // them too, instead of only ever showing application.created/updated/deleted.
    supabase
      .from("application_notes")
      .select("id, content, user_id, created_at")
      .eq("tenant_id", tenantId)
      .eq("application_id", applicationId)
      .order("created_at", { ascending: false })
      .limit(50),
  ]);

  if (logsResult.error) throw logsResult.error;
  if (notesResult.error) throw notesResult.error;

  const noteActivities: LeadActivity[] = (notesResult.data || []).map((n) => ({
    id: `note-${n.id}`,
    action: "application.note_added",
    entity_type: "application",
    changes: { note: { old: null, new: n.content } },
    user_id: n.user_id,
    created_at: n.created_at,
  }));

  return [...((logsResult.data as LeadActivity[]) || []), ...noteActivities]
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())
    .slice(0, 50);
}

// ── Home-view query helpers ──────────────────────────────────────────────────

export interface ScheduleActivity {
  id: string;
  activity_type: string;
  subject: string | null;
  scheduled_at: string;
  location: string | null;
  lead_id: string;
  leads: { id: string; first_name: string | null; last_name: string | null } | null;
}

export async function getMySchedule(tenantId: string, userId: string): Promise<ScheduleActivity[]> {
  const supabase = await createServiceClient();
  const { data, error } = await supabase
    .from("lead_activities")
    .select("id, activity_type, subject, scheduled_at, location, lead_id, leads(id, first_name, last_name)")
    .eq("tenant_id", tenantId)
    .eq("user_id", userId)
    .in("activity_type", ["meeting", "call"])
    .not("scheduled_at", "is", null)
    .is("completed_at", null)
    .order("scheduled_at", { ascending: true })
    .limit(20);

  if (error) return [];
  return (data ?? []) as unknown as ScheduleActivity[];
}

export interface PersonalTask {
  id: string;
  tenant_id: string;
  title: string;
  description: string | null;
  status: TaskStatus;
  priority: TaskPriority;
  due_date: string | null;
  assignee_id: string | null;
  assigned_by_id: string | null;
  assigned_by_name: string | null;
  project_id: string | null;
  lead_id: string | null;
  deal_id: string | null;
  is_billable: boolean;
  position: number;
  tags: string[];
  created_at: string;
  updated_at: string;
  leads: { id: string; first_name: string | null; last_name: string | null } | null;
  deals: { id: string; name: string } | null;
  projects: { id: string; name: string } | null;
}

export interface MyTasksResult {
  open: PersonalTask[];
  done: PersonalTask[];
}

/** Batch-resolve display names for a set of user IDs (single auth.admin.listUsers() call — no N+1). `strict`: a failed or timed-out read throws instead of returning no names. */
export async function resolveUserNames(userIds: string[], opts: { strict?: boolean } = {}): Promise<Map<string, string>> {
  const ids = Array.from(new Set(userIds.filter(Boolean)));
  const map = new Map<string, string>();
  if (ids.length === 0) return map;

  const supabase = await createServiceClient();
  const TIMEOUT_MS = 7_000;
  try {
    const timeoutPromise = new Promise<null>((resolve) => setTimeout(() => resolve(null), TIMEOUT_MS));
    const result = await Promise.race([
      supabase.auth.admin.listUsers({ perPage: 1000 }).then((r) => {
        if (r.error && opts.strict) throw r.error;
        return r.data;
      }),
      timeoutPromise,
    ]);
    if (!result && opts.strict) throw new Error("timed out");
    for (const u of result?.users ?? []) {
      if (!ids.includes(u.id)) continue;
      const meta = u.user_metadata as Record<string, unknown> | undefined;
      map.set(u.id, resolveDisplayName(u.email || "", meta));
    }
  } catch (err) {
    console.error("[resolveUserNames] auth.admin.listUsers() failed", err);
    if (opts.strict) throw new Error(`resolveUserNames: ${err instanceof Error ? err.message : String(err)}`);
  }
  return map;
}

export async function getMyTasks(tenantId: string, userId: string): Promise<MyTasksResult> {
  const supabase = await createServiceClient();
  const { data, error } = await supabase
    .from("tasks")
    .select("*, leads(id, first_name, last_name), deals(id, name), projects(id, name)")
    .eq("tenant_id", tenantId)
    .eq("assignee_id", userId)
    .order("due_date", { ascending: true, nullsFirst: false })
    .order("created_at", { ascending: false });

  if (error) return { open: [], done: [] };

  const rawTasks = await maskTaskLeadNames(() => supabase, tenantId, (data ?? []) as unknown as Omit<PersonalTask, "assigned_by_name">[]);
  const nameMap = await resolveUserNames(rawTasks.map((t) => t.assigned_by_id).filter((id): id is string => !!id));
  const tasks: PersonalTask[] = rawTasks.map((t) => ({
    ...t,
    assigned_by_name: t.assigned_by_id ? nameMap.get(t.assigned_by_id) ?? null : null,
  }));

  return {
    open: tasks.filter((t) => t.status !== "done"),
    done: tasks.filter((t) => t.status === "done").slice(0, 10),
  };
}

/**
 * task_id -> active_timer id, for the caller's own running timers only.
 * Used to seed Home's per-row timer buttons with the right initial state
 * (e.g. a timer left running from a previous session) without a client
 * round-trip. Server-rendered, so this only ever runs when the page has
 * already gated on FEATURES.TIME_TRACKING — no request for tenants without it.
 */
export async function getMyActiveTimers(tenantId: string, userId: string): Promise<Record<string, string>> {
  const supabase = await createServiceClient();
  const { data, error } = await supabase
    .from("active_timers")
    .select("id, task_id")
    .eq("tenant_id", tenantId)
    .eq("user_id", userId);

  if (error || !data) return {};
  return Object.fromEntries(data.map((t) => [t.task_id as string, t.id as string]));
}

export interface EmailSnapshotItem {
  id: string;
  from_email: string;
  from_name: string | null;
  subject: string | null;
  received_at: string | null;
  thread_id: string;
}

export interface EmailSnapshot {
  items: EmailSnapshotItem[];
  unreadCount: number;
}

export async function getMyEmailSnapshot(tenantId: string, userId: string): Promise<EmailSnapshot> {
  const supabase = await createServiceClient();

  const { data: accounts } = await supabase
    .from("connected_email_accounts")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("user_id", userId);

  const ids = (accounts ?? []).map((a) => a.id);
  if (ids.length === 0) return { items: [], unreadCount: 0 };

  const { data: emails, count } = await supabase
    .from("emails")
    .select("id, from_email, from_name, subject, received_at, thread_id", { count: "exact" })
    .in("connected_email_account_id", ids)
    .eq("direction", "inbound")
    .is("read_at", null)
    .order("received_at", { ascending: false })
    .limit(5);

  return {
    items: (emails ?? []) as EmailSnapshotItem[],
    unreadCount: count ?? 0,
  };
}

export interface RecentNotification {
  id: string;
  type: string;
  title: string;
  message: string;
  link: string | null;
  read_at: string | null;
  created_at: string;
}

export async function getRecentNotifications(
  tenantId: string,
  userId: string,
  /** EDGEX-306: inbox alerts carry message text, so a member who can't open the Inbox doesn't get them. */
  hideInbox: boolean,
): Promise<RecentNotification[]> {
  const supabase = await createServiceClient();
  let query = supabase
    .from("notifications")
    .select("id, type, title, message, link, read_at, created_at")
    .eq("tenant_id", tenantId)
    .eq("user_id", userId);
  if (hideInbox) query = query.not("type", "like", "inbox.%");
  const { data, error } = await query
    .order("created_at", { ascending: false })
    .limit(8);

  if (error) return [];
  return maskAlerts(supabase, tenantId, (data ?? []) as RecentNotification[]);
}

// ---- Home: my open conversations (Inbox widget) ----

export interface InboxConversationItem {
  id: string;
  contact_display_name: string | null;
  contact_phone: string | null;
  last_message_preview: string | null;
  last_message_at: string | null;
  unread_count: number;
}

export interface InboxSnapshot {
  items: InboxConversationItem[];
  unreadCount: number;
}

/** Open conversations assigned to the current user (the home Inbox widget). */
export async function getMyInboxSnapshot(tenantId: string, userId: string, role: string): Promise<InboxSnapshot> {
  const supabase = await createServiceClient();
  const { data } = await supabase
    .from("conversations")
    .select("id, lead_id, contact_display_name, contact_phone, last_message_preview, last_message_at, unread_count")
    .eq("tenant_id", tenantId)
    .eq("assigned_to_user_id", userId)
    .eq("status", "open")
    .order("last_message_at", { ascending: false, nullsFirst: false })
    .limit(5);

  const rows = (data ?? []) as (InboxConversationItem & { lead_id: string | null })[];
  await maskChatCards(supabase, { tenantId, userId, role }, rows);
  const items: InboxConversationItem[] = rows.map(({ lead_id: _lead, ...item }) => item);
  const unreadCount = items.reduce((n, c) => n + (c.unread_count || 0), 0);
  return { items, unreadCount };
}

// ---- Home: leave attention counts ----

export interface LeaveHomeSummary {
  pendingLeaveApprovals: number;
  myPendingLeave: number;
}

/**
 * Pending-leave counts for the Home attention summary: requests waiting on
 * *my* approval (all pending requests for canManageHR, else only ones
 * resolved to me as approver) and my own pending requests.
 */
export async function getLeaveForHome(
  tenantId: string,
  userId: string,
  hasManageHR: boolean,
): Promise<LeaveHomeSummary> {
  const supabase = await createServiceClient();

  const { data: membership } = await supabase
    .from("tenant_users")
    .select("id")
    .eq("tenant_id", tenantId)
    .eq("user_id", userId)
    .maybeSingle();
  const selfTenantUserId = (membership as { id: string } | null)?.id ?? null;
  if (!selfTenantUserId) return { pendingLeaveApprovals: 0, myPendingLeave: 0 };

  let approvalsQuery = supabase
    .from("leave_requests")
    .select("id", { count: "exact", head: true })
    .eq("tenant_id", tenantId)
    .eq("approval_status", "pending");
  if (!hasManageHR) approvalsQuery = approvalsQuery.eq("approver_tenant_user_id", selfTenantUserId);

  const [approvalsRes, mineRes] = await Promise.all([
    approvalsQuery,
    supabase
      .from("leave_requests")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId)
      .eq("tenant_user_id", selfTenantUserId)
      .eq("approval_status", "pending"),
  ]);

  return {
    pendingLeaveApprovals: approvalsRes.count ?? 0,
    myPendingLeave: mineRes.count ?? 0,
  };
}

// ---- Home: outreach drafts due (Attention summary line + sidebar badge) ----

/**
 * Count of MY pending outreach drafts already due (personal scope, every
 * role including owner/admin — this is My-Work, not the company worklist).
 * Mirrors the /api/v1/outreach/drafts worklist's active-enrollment inner
 * join so a paused/completed enrollment's draft drops out of the count.
 * Caller must gate on getFeatureAccess(industryId, FEATURES.OUTREACH) first.
 */
export async function getOutreachDueForHome(tenantId: string, userId: string): Promise<number> {
  const db = await scopedClientForTenant(tenantId);
  const { count } = await db
    .from("sequence_step_drafts")
    .select("id, sequence_enrollments!inner(status)", { count: "exact", head: true })
    .eq("assigned_to", userId)
    .eq("status", "pending")
    .lte("due_at", new Date().toISOString())
    .eq("sequence_enrollments.status", "active");
  return count ?? 0;
}

// ---- Home: my own recent actions (Recent Activity widget) ----

export interface RecentActivityItem {
  id: string;
  title: string;
  message: string;
  link: string | null;
  read_at: string | null;
  created_at: string;
  entity_type: string;
}

const AUDIT_ACTION_LABELS: Record<string, string> = {
  "lead.submission": "New lead submission",
  "lead.updated": "Updated a lead",
  "lead.merged": "Merged a duplicate lead",
  "lead.note_added": "Added a note",
  "lead.branch_shared": "Shared a lead to a branch",
  "lead.branch_revoked": "Removed a lead from a branch",
  "lead.branch_assigned": "Assigned a lead in a branch",
  "consent.sent": "Sent a consent request",
  "consent.signed": "Recorded a signed consent",
  "consent_template.updated": "Updated the consent template",
};

function labelForAuditAction(action: string): string {
  return (
    AUDIT_ACTION_LABELS[action] ??
    action.replace(/[._]/g, " ").replace(/\b\w/g, (c) => c.toUpperCase())
  );
}

/**
 * The current user's own recent actions (from audit_logs, actor = me) — what
 * *I* did, not notifications sent to me. Lead entities are enriched with the
 * lead name + a deep link.
 */
export async function getMyRecentActivity(
  tenantId: string,
  userId: string,
): Promise<RecentActivityItem[]> {
  const supabase = await createServiceClient();
  const { data, error } = await supabase
    .from("audit_logs")
    .select("id, action, entity_type, entity_id, created_at")
    .eq("tenant_id", tenantId)
    .eq("user_id", userId)
    .order("created_at", { ascending: false })
    .limit(30);

  if (error || !data) return [];
  const rows = data as Array<{
    id: string;
    action: string;
    entity_type: string;
    entity_id: string;
    created_at: string;
  }>;

  // Enrich lead entities with their names in one batch query.
  const leadIds = Array.from(
    new Set(rows.filter((r) => r.entity_type === "lead").map((r) => r.entity_id)),
  );
  const nameById = new Map<string, string>();
  if (leadIds.length > 0) {
    const { data: leads } = await supabase
      .from("leads")
      .select("id, first_name, last_name")
      .in("id", leadIds);
    for (const l of (leads ?? []) as Array<{ id: string; first_name: string | null; last_name: string | null }>) {
      const name = [l.first_name, l.last_name].filter(Boolean).join(" ").trim();
      if (name) nameById.set(l.id, name);
    }
  }

  return rows.map((r) => ({
    id: r.id,
    title: labelForAuditAction(r.action),
    message:
      r.entity_type === "lead"
        ? nameById.get(r.entity_id) ?? "Lead"
        : r.entity_type.replace(/_/g, " "),
    link: r.entity_type === "lead" ? `/leads/${r.entity_id}` : null,
    // Past actions render as a neutral (non-alert) dot.
    read_at: r.created_at,
    created_at: r.created_at,
    entity_type: r.entity_type,
  }));
}

export async function getImportSourceReconciliation(
  tenantId: string,
  stagingListId: string,
): Promise<ImportSourceReconciliationRow[]> {
  const supabase = await createServiceClient();
  const { data, error } = await supabase.rpc("reconcile_import_sources", {
    p_tenant: tenantId,
    p_staging_list: stagingListId,
  });
  if (error) throw error;
  return (data ?? []) as ImportSourceReconciliationRow[];
}


export interface TeamMemberWithPosition {
  user_id: string;
  display: string;
  position_name: string | null;
  position_slug: string | null;
}

export async function getTeamMembersWithPositions(
  tenantId: string,
): Promise<TeamMemberWithPosition[]> {
  const supabase = await createServiceClient();
  const { data: members, error } = await supabase
    .from("tenant_users")
    .select("user_id, positions(name, slug)")
    .eq("tenant_id", tenantId);

  if (error) throw error;

  const TIMEOUT_MS = 7_000;
  let authData2: Awaited<ReturnType<typeof supabase.auth.admin.listUsers>>["data"] | null = null;
  try {
    const timeoutPromise = new Promise<null>((resolve) =>
      setTimeout(() => resolve(null), TIMEOUT_MS)
    );
    const result = await Promise.race([
      supabase.auth.admin.listUsers().then((r) => r.data),
      timeoutPromise,
    ]);
    authData2 = result;
    if (!result) {
      console.error("[getTeamMembersWithPositions] auth.admin.listUsers() timed out after", TIMEOUT_MS, "ms");
    }
  } catch (listErr) {
    console.error("[getTeamMembersWithPositions] auth.admin.listUsers() failed", listErr);
  }
  const userMap = new Map<string, { email: string; name: string }>();
  for (const u of authData2?.users || []) {
    const email = u.email || "";
    const meta = u.user_metadata as Record<string, unknown> | undefined;
    userMap.set(u.id, { email, name: resolveDisplayName(email, meta) });
  }

  return (members || []).map((m) => {
    const posEmbed = Array.isArray(m.positions)
      ? (m.positions[0] ?? null)
      : m.positions;
    const user = userMap.get(m.user_id) ?? { email: "", name: "" };
    return {
      user_id: m.user_id,
      display: user.name || user.email.split("@")[0] || user.email,
      position_name: (posEmbed as { name?: string; slug?: string } | null)?.name ?? null,
      position_slug: (posEmbed as { name?: string; slug?: string } | null)?.slug ?? null,
    };
  });
}
