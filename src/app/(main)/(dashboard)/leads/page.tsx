import { redirect, notFound } from "next/navigation";
import { cookies } from "next/headers";
import { getCurrentUserTenant, getLeadsPage, getLeadListsByTenant, getTeamMembers, getPipelineStages, getFormConfigsForTenant, getBranches, getListPipeline, getOpenTaskLeadIds, getChecklistCounts, getTaskCounts } from "@/lib/supabase/queries";
import { getLeadCollaboratorsMapForLeads } from "@/lib/leads/collaborators";
import { getLeadAggregates, listStatusKey, type AggregateScope } from "@/lib/leads/aggregates";
import { createServiceClient } from "@/lib/supabase/server";
import { LeadsTable } from "@/components/dashboard/leads-table";
import { isLeadsToolbarV2 } from "@/lib/leads/toolbar-v2";
import { parseViewParam } from "@/lib/view-param";
import type { LeadsBoardConfig } from "@/components/dashboard/leads/board-config";
import { ListKanbanView } from "@/components/dashboard/leads/list-kanban-view";
import { FunnelKanbanBoard } from "@/components/dashboard/leads/funnel-kanban-board";
import { canSeeNav, canAccessList, leadQueryScope, isSharedPoolList, resolveEffectiveBranch } from "@/lib/api/permissions";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { POSITION_ROUTE_MAP as POSITION_HOME_LIST } from "@/industries/education-consultancy/features/new-leads-triage/position-routing";
import { filterAssignableMembersByChain } from "@/lib/leads/assignable";
import { canBypassProspectQualification } from "@/lib/leads/prospect-qualification";
import { resolveThresholds } from "@/industries/education-consultancy/features/team-performance/lib/thresholds";
import { canOpenNamedList, isNewLeadsStage, masterViewExcludeIds } from "@/lib/leads/master-exclusion";
import { decodeFilterTree } from "@/lib/filters/serialize";
import { isOffFunnelLeadList } from "@/lib/leads/list-funnel";
import type { TenantEntity, Industry, LeadList, PipelineWithCounts, Lead, PipelineLead, TenantConfig } from "@/types/database";
import { PageTitle } from "@/components/ui/page-title";

const FUNNEL_LABELS: Record<string, string> = {
  lead_processing: "Lead Processing",
  sales_leads: "Sales Leads",
};

export default async function LeadsPage({
  searchParams,
}: {
  searchParams: Promise<{ list?: string; view?: string; funnel?: string; f?: string }>;
}) {
  const tenantData = await getCurrentUserTenant();
  if (!tenantData) redirect("/login");
  if (!canSeeNav(tenantData.permissions, "/leads")) redirect("/dashboard");

  const { list: listSlug, view, funnel: funnelParam, f: filterParam } = await searchParams;
  // EDGEX-216: on the v2 toolbar path (education + advanced filters) a board request is NOT a separate page — it is
  // the same LeadsTable with its Board view on (?view=board, or the legacy ?view=kanban). Every other path keeps
  // today's separate Kanban pages exactly as they were.
  const toolbarV2 = isLeadsToolbarV2(tenantData.tenant.industry_id);
  const viewMode2 = view === "kanban" && !toolbarV2 ? "kanban" : "list";

  const [serviceClient, cookieStore] = await Promise.all([
    createServiceClient(),
    cookies(),
  ]);

  const branchCookieVal = cookieStore.get("edgex_branch")?.value ?? null;

  // EDGEX-249: these need only the tenant, so they start now and run alongside everything below (awaited once, further down).
  const independentP = Promise.all([
    getTeamMembers(tenantData.tenant.id),
    getPipelineStages(tenantData.tenant.id),
    getFormConfigsForTenant(tenantData.tenant.id),
    tenantData.tenant.industry_id
      ? serviceClient
          .from("industries")
          .select("*")
          .eq("id", tenantData.tenant.industry_id)
          .single()
      : Promise.resolve({ data: null }),
    serviceClient
      .from("tenant_entities")
      .select("*")
      .eq("tenant_id", tenantData.tenant.id)
      .eq("is_active", true)
      .order("position", { ascending: true }),
    // Follow-up-needed / callback-due row badges (education_consultancy only) need the
    // same tenant-configurable thresholds the Team & Lead Performance dashboard reads —
    // one threshold, one meaning (see resolveThresholds()'s own doc comment).
    tenantData.tenant.industry_id === "education_consultancy"
      ? serviceClient.from("tenants").select("config").eq("id", tenantData.tenant.id).single()
      : Promise.resolve({ data: null }),
  ]);
  independentP.catch(() => {}); // awaited below; this only stops an unhandled-rejection warning if a notFound()/redirect() exits first

  const hasLeadLists = getFeatureAccess(tenantData.tenant.industry_id, FEATURES.LEAD_LISTS);

  // Fetch branches up front (also reused below for the table's branch picker) so the
  // stale/invalid edgex_branch cookie can be validated before it's applied to scope.
  // Branches and the lead lists are independent, so they load together.
  const [branches, listsFetched] = await Promise.all([
    tenantData.entitlements.maxBranches > 1 ? getBranches(tenantData.tenant.id) : Promise.resolve([]),
    hasLeadLists ? getLeadListsByTenant(tenantData.tenant.id) : Promise.resolve([] as LeadList[]),
  ]);
  const effectiveBranch = resolveEffectiveBranch(
    branchCookieVal,
    branches.map((b) => b.id),
  );
  const selectedBranchId = effectiveBranch;

  // Build base scope; for all-scope admins apply the validated branch filter from the header switcher
  const poolSlug = tenantData.tenant.industry_id === "education_consultancy" && tenantData.positionSlug
    ? (POSITION_HOME_LIST[tenantData.positionSlug] ?? null)
    : null;
  const scope = leadQueryScope(tenantData.permissions, tenantData.userId, tenantData.branchId, poolSlug);
  if (tenantData.permissions.leadScope === "all" && effectiveBranch) {
    scope.branchId = effectiveBranch;
  }

  const isAdminOrOwner = tenantData.role === "owner" || tenantData.role === "admin";

  // Resolve list slug → list object (and archive exclusion for master view)
  let activeList: LeadList | null = null;
  let allLists: LeadList[] = [];
  let activeFunnelLists: LeadList[] = [];
  if (hasLeadLists) {
    allLists = listsFetched;

    // it_agency funnel workspace (?funnel=lead_processing|sales_leads, no ?list=): all
    // of the funnel's stage-lists at once. Access-filtered same as any other list.
    if (!listSlug && funnelParam) {
      activeFunnelLists = allLists
        .filter((l) => l.funnel_key === funnelParam)
        .filter((l) =>
          canAccessList(
            tenantData.permissions,
            l.access as { mode: string; positionIds?: string[] },
            tenantData.positionId,
            l.id,
          ),
        )
        .sort((a, b) => a.sort_order - b.sort_order);
    }

    if (listSlug) {
      const found = allLists.find((l) => l.slug === listSlug);
      if (found) {
        // Staging lists (e.g. New Leads) are admin/owner only — block direct ?list= URL bypass.
        if (found.is_staging && !isAdminOrOwner) notFound();
        // Archive/Delete lists are admin/owner only — same bypass block.
        if (isOffFunnelLeadList(found) && !isAdminOrOwner) notFound();
        const accessible = canAccessList(
          tenantData.permissions,
          found.access as { mode: string; positionIds?: string[] },
          tenantData.positionId,
          found.id,
        );
        if (!accessible) notFound(); // bar URL bypass: forbidden list → 404, not master view
        activeList = found;
      }
    }
    // "All Leads" (no ?list=): every role sees the global master view, scoped by their
    // existing visibility rules (own/branch/all — see `scope` above). No position-based
    // redirect — clicking "All Leads" must always show the master view, not a stage.

    // An explicit `stage is_any_of` filter (?f=) lifts the staging/archive hide for the lists it names, admin/owner only and within `access`.
    const decodedFilter = filterParam ? decodeFilterTree(filterParam) : null;
    const excludeIds = masterViewExcludeIds(allLists, decodedFilter?.ok ? decodedFilter.tree : null, (id) => {
      const l = allLists.find((x) => x.id === id);
      return !!l && canOpenNamedList({ role: tenantData.role, permissions: tenantData.permissions, positionId: tenantData.positionId }, l);
    }, (l) => isNewLeadsStage(tenantData.tenant.industry_id, l)); // EDGEX-281: New Leads is a real stage of All leads for owner/admin
    if (activeList?.slug === "delete") {
      scope.onlyDeleted = true; // Delete view = recycle bin of soft-deleted leads
    } else if (activeList) {
      scope.listId = activeList.id;
      // Shared-pool override: for own-scope holders, this list is a branch-wide pool.
      // Widen from own-only to their whole branch (reuses the branch-scope path in getLeads).
      // Guard: no branch ⇒ don't widen (stays own-scope), mirroring the §4.1 NULL-branch rule.
      if (isSharedPoolList(tenantData.permissions, activeList.id) && tenantData.branchId) {
        scope.restrictToSelf = false;
        scope.branchId = tenantData.branchId;
      }
    } else if (activeFunnelLists.length > 0) {
      scope.listIds = activeFunnelLists.map((l) => l.id);
    } else {
      scope.excludeListIds = excludeIds;
    }
  }

  // View mode for the leads table: "trash" (recycle bin), "archived", or "normal".
  const tableViewMode: "trash" | "archived" | "normal" =
    activeList?.slug === "delete" ? "trash" : activeList?.is_archive ? "archived" : "normal";
  const intakeListId = allLists.find((l) => l.is_intake)?.id ?? null;

  // Kanban is only available for normal (non-trash, non-archive) lists that have a pipeline
  const canShowKanban =
    viewMode2 === "kanban" &&
    activeList !== null &&
    tableViewMode === "normal";

  // Funnel-level kanban: columns are the funnel's stages (lists), not one list's statuses.
  const canShowFunnelKanban = viewMode2 === "kanban" && activeList === null && activeFunnelLists.length > 0;

  const isKanban = canShowKanban || canShowFunnelKanban;
  const excludeOtherType = tenantData.tenant.industry_id === "education_consultancy";
  const LIST_PAGE_SIZE = 25;

  // EDGEX-249: `scope` is final here, so the list view's first page starts now and loads while the pipeline below does.
  const leadsP = isKanban
    ? Promise.resolve({ leads: [] as Lead[], total: 0 })
    : getLeadsPage(tenantData.tenant.id, { ...scope, excludeOtherType }, 1, LIST_PAGE_SIZE, {
        // EDGEX-122: v2 table (same condition as leads-table.tsx useToolbarV2) paints in its own default sort.
        v2DefaultSort:
          process.env.NEXT_PUBLIC_ADVANCED_FILTERS === "1" &&
          tenantData.tenant.industry_id === "education_consultancy",
      });
  leadsP.catch(() => {}); // awaited below; see independentP

  // Load the list's pipeline when kanban is requested
  const listPipelineResult =
    canShowKanban && activeList
      ? await getListPipeline(activeList.id, tenantData.tenant.id)
      : null;

  // EDGEX-216 (v2 toolbar only): the Board's column definitions, so the page's own toggle can show a board
  // without leaving the page. The columns' cards are fetched client-side from the page's own query.
  let boardConfig: LeadsBoardConfig | undefined;
  if (toolbarV2 && tableViewMode === "normal") {
    const bypass = canBypassProspectQualification(tenantData.permissions.baseTier, tenantData.positionSlug);
    const restrictToSelf = tenantData.permissions.leadScope === "own";
    if (activeList && activeList.pipeline_id) {
      const lp = await getListPipeline(activeList.id, tenantData.tenant.id);
      if (lp) {
        boardConfig = {
          kind: "list",
          listSlug: activeList.slug,
          pipeline: { ...lp.pipeline, stage_count: lp.stages.length, lead_count: 0 },
          stages: lp.stages,
          restrictToSelf,
        };
      }
    } else if (activeList === null && activeFunnelLists.length > 0) {
      boardConfig = { kind: "funnel", lists: activeFunnelLists, restrictToSelf, bypassQualification: bypass };
    }
  }

  const KANBAN_PAGE_SIZE = 20;

  // Kanban: per-column first pages (20 cards) + true counts from lead_aggregates
  // (migration 194) — replaces the old full-list-load getLeads(50000) (KANBAN-
  // PAGINATION-BRIEF §3.1). List view (below) is unaffected — it keeps getLeadsPage().
  const aggScope: AggregateScope = {
    restrictToSelf: scope.restrictToSelf,
    userId: scope.userId,
    branchId: scope.branchId,
    userBranchId: scope.userBranchId,
    crossBranchPoolListSlug: scope.crossBranchPoolListSlug,
    pipelineIds: scope.pipelineIds,
    excludeOtherType,
  };

  const kanbanColumns: Record<string, { cards: Lead[]; total: number }> = {};
  let kanbanLeadCount = 0;
  if (canShowKanban && listPipelineResult && activeList) {
    const [listAggregates, columnPages] = await Promise.all([
      getLeadAggregates(tenantData.tenant.id, { ...aggScope, listIdEq: activeList.id }, new Date()),
      Promise.all(
        listPipelineResult.stages.map((stage) =>
          getLeadsPage(
            tenantData.tenant.id,
            { ...scope, status: stage.slug, excludeOtherType },
            1,
            KANBAN_PAGE_SIZE,
            { skipCount: true },
          ).then((r) => [stage.id, stage.slug, r.leads] as const),
        ),
      ),
    ]);
    for (const [stageId, statusSlug, cards] of columnPages) {
      kanbanColumns[stageId] = {
        cards,
        total: listAggregates.listStatusCounts[listStatusKey(activeList.id, statusSlug)] ?? 0,
      };
    }
    kanbanLeadCount = listAggregates.total;
  } else if (canShowFunnelKanban) {
    const [funnelAggregates, columnPages] = await Promise.all([
      getLeadAggregates(
        tenantData.tenant.id,
        { ...aggScope, listIdAny: activeFunnelLists.map((l) => l.id) },
        new Date(),
      ),
      Promise.all(
        activeFunnelLists.map((list) =>
          getLeadsPage(
            tenantData.tenant.id,
            { ...scope, listId: list.id, excludeOtherType },
            1,
            KANBAN_PAGE_SIZE,
            { skipCount: true },
          ).then((r) => [list.id, r.leads] as const),
        ),
      ),
    ]);
    for (const [listId, cards] of columnPages) {
      kanbanColumns[listId] = { cards, total: funnelAggregates.list[listId] ?? 0 };
    }
  }
  // Both render branches below need the same cards typed as PipelineLead — mirrors the
  // pre-existing `leads: any[]` prop the boards took. checklist_total/checklist_completed
  // aren't in /api/v1/leads' column projection, so they're batched in separately below
  // (PIPELINE-CARD-REDESIGN) rather than selected here.
  const kanbanColumnsForBoards = kanbanColumns as unknown as Record<
    string,
    { cards: PipelineLead[]; total: number }
  >;

  if (isKanban) {
    const kanbanLeadIds = Object.values(kanbanColumnsForBoards).flatMap((c) => c.cards.map((l) => l.id));
    const [checklistCounts, taskCounts] = await Promise.all([
      getChecklistCounts(tenantData.tenant.id, kanbanLeadIds),
      getTaskCounts(tenantData.tenant.id, kanbanLeadIds),
    ]);
    for (const col of Object.values(kanbanColumnsForBoards)) {
      for (const card of col.cards) {
        const counts = checklistCounts[card.id];
        card.checklist_total = counts?.total ?? 0;
        card.checklist_completed = counts?.completed ?? 0;
        const tasks = taskCounts[card.id];
        card.task_total = tasks?.total ?? 0;
        card.task_completed = tasks?.completed ?? 0;
      }
    }
  }

  const [leadsResult, [teamMembers, stages, formConfigs, industryResult, entitiesResult, tenantConfigResult]] =
    await Promise.all([leadsP, independentP]);
  const { leads, total: leadsTotal } = leadsResult;
  const touchThresholds = resolveThresholds((tenantConfigResult.data?.config ?? null) as TenantConfig | null);

  // it_agency "no next task" signal (Sales Leads) — cheap at today's volumes; scoped to
  // this render's lead set, not the whole tenant. Independent of the collaborators lookup, so they load together.
  const [leadCollaboratorsMap, openTaskLeadIds] = await Promise.all([
    getLeadCollaboratorsMapForLeads(
      serviceClient,
      tenantData.tenant.id,
      isKanban ? Object.values(kanbanColumns).flatMap((c) => c.cards.map((l) => l.id)) : leads.map((l) => l.id),
    ),
    tenantData.tenant.industry_id === "it_agency" && leads.length > 0
      ? getOpenTaskLeadIds(tenantData.tenant.id, leads.map((l) => l.id))
      : Promise.resolve(undefined),
  ]);

  const memberMap = Object.fromEntries(teamMembers.map((m) => [m.user_id, m.email]));
  const memberNames = Object.fromEntries(teamMembers.map((m) => [m.user_id, m.name]));
  const memberBranchMap = Object.fromEntries(
    teamMembers.filter((m) => m.branch_id).map((m) => [m.user_id, m.branch_id as string])
  );
  const formMap = Object.fromEntries(formConfigs.map((f) => [f.id, f.name]));
  const roleMap = Object.fromEntries(
    teamMembers.map((m) => [m.user_id, m.position_name ?? m.role])
  );
  const positionSlugMap = Object.fromEntries(
    teamMembers.map((m) => [m.user_id, m.position_slug])
  );

  const industry = industryResult.data as Industry | null;
  const entities = (entitiesResult.data || []) as TenantEntity[];

  const pageHeading = activeList
    ? activeList.name
    : activeFunnelLists.length > 0
    ? FUNNEL_LABELS[funnelParam as string] ?? "All Leads"
    : "All Leads";

  // Pass lead lists (accessible ones) for the move-to-list selector
  const accessibleLists = hasLeadLists
    ? allLists.filter((l) =>
        canAccessList(
          tenantData.permissions,
          l.access as { mode: string; positionIds?: string[] },
          tenantData.positionId,
          l.id,
        )
      )
    : [];

  const isAdmin = tenantData.role === "owner" || tenantData.role === "admin";
  const assignableMembers = filterAssignableMembersByChain(teamMembers, {
    baseTier: tenantData.permissions.baseTier,
    leadScope: tenantData.permissions.leadScope,
    branchId: tenantData.branchId,
    positionSlug: tenantData.positionSlug,
    industryId: tenantData.tenant.industry_id,
    selfUserId: tenantData.userId,
  });

  // Render kanban board when requested and list has a pipeline
  if (canShowKanban && listPipelineResult && activeList) {
    const pipeline: PipelineWithCounts = {
      ...listPipelineResult.pipeline,
      stage_count: listPipelineResult.stages.length,
      lead_count: kanbanLeadCount,
    };

    return (
      <div className="flex flex-col h-full min-h-0">
        <PageTitle className="shrink-0 pl-4 pt-4 mb-2 pr-4">{pageHeading}</PageTitle>
        <ListKanbanView
          listSlug={activeList.slug}
          pipeline={pipeline}
          stages={listPipelineResult.stages}
          initialColumns={kanbanColumnsForBoards}
          role={tenantData.role as "owner" | "admin" | "viewer" | "staff"}
          userId={tenantData.userId}
          tenantId={tenantData.tenant.id}
          teamMembers={teamMembers}
          entities={entities}
          entityLabel={industry?.entity_type_label}
          industryId={tenantData.tenant.industry_id}
          isAdmin={isAdmin}
          canEditLeads={tenantData.permissions.canEditLeads}
          restrictToSelf={tenantData.permissions.leadScope === "own"}
          isTeamScoped={tenantData.permissions.leadScope === "team"}
          leadCollaborators={leadCollaboratorsMap}
          formMap={formMap}
        />
      </div>
    );
  }

  // Funnel-level kanban: columns = the funnel's stages (lists)
  if (canShowFunnelKanban) {
    return (
      <div className="flex flex-col h-full min-h-0">
        <PageTitle className="shrink-0 pl-4 pt-4 mb-2 pr-4">{pageHeading}</PageTitle>
        <FunnelKanbanBoard
          lists={activeFunnelLists}
          initialColumns={kanbanColumnsForBoards}
          canEdit={tenantData.permissions.canEditLeads ?? tenantData.role !== "viewer"}
          restrictToSelf={tenantData.permissions.leadScope === "own"}
          userId={tenantData.userId}
          industryId={tenantData.tenant.industry_id}
          bypassQualification={canBypassProspectQualification(
            tenantData.permissions.baseTier, tenantData.positionSlug
          )}
          teamMembers={teamMembers}
        />
      </div>
    );
  }

  // Default: list view
  const hasListPipeline = !!(activeList && activeList.pipeline_id) || activeFunnelLists.length > 0;

  return (
    <div className="flex flex-col h-full min-h-0">
      <LeadsTable
        pageHeading={pageHeading}
        pageHeadingClassName="shrink-0 pl-4 pt-4 mb-4 pr-4"
        leads={leads}
        serverPaginated
        initialTotal={leadsTotal}
        openTaskLeadIds={openTaskLeadIds}
        leadCollaborators={leadCollaboratorsMap}
        memberMap={memberMap}
        memberNames={memberNames}
        stages={stages}
        formMap={formMap}
        role={tenantData.role as "owner" | "admin" | "viewer" | "staff"}
        tenantId={tenantData.tenant.id}
        teamMembers={teamMembers}
        entities={entities}
        entityLabel={industry?.entity_type_label}
        currentUserId={tenantData.userId}
        industryId={tenantData.tenant.industry_id}
        branches={branches}
        maxBranches={tenantData.entitlements.maxBranches}
        selectedBranchId={selectedBranchId}
        userBranchId={tenantData.branchId}
        leadLists={accessibleLists}
        viewMode={tableViewMode}
        {...(tableViewMode === "archived"
          ? { extraDefaultVisibleKeys: ["archived_from_stage", "archived_from_status", "archived_by", "archived_at"] }
          : {})}
        intakeListId={intakeListId}
        canExport={tenantData.permissions.canExport}
        canEditLeads={tenantData.permissions.canEditLeads}
        assignableMembers={assignableMembers}
        memberBranchMap={memberBranchMap}
        defaultListId={activeList && !activeList.is_staging && !activeList.is_archive ? activeList.id : undefined}
        lockedList={
          activeList && activeList.slug !== "delete"
            ? { id: activeList.id, name: activeList.name, is_archive: activeList.is_archive }
            : undefined
        }
        activeListSlug={activeList?.slug ?? null}
        activeFunnelKey={activeFunnelLists.length > 0 ? funnelParam ?? null : null}
        hasListPipeline={hasListPipeline}
        boardConfig={boardConfig}
        initialView={boardConfig && parseViewParam(view) === "board" ? "board" : "list"}
        isTeamScoped={tenantData.permissions.leadScope === "team"}
        roleMap={roleMap}
        positionSlugMap={positionSlugMap}
        allLeadLists={allLists.filter((l) => !l.is_archive && !l.is_staging)}
        currentUserPositionSlug={tenantData.positionSlug}
        followUpStaleDays={touchThresholds.followUpStaleDays}
      />
    </div>
  );
}
