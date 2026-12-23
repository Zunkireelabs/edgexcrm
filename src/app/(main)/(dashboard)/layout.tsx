import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { getCurrentUserTenant, getFormConfigsForTenant, getBranches, getLeadListsByTenant } from "@/lib/supabase/queries";
import { getCachedUser } from "@/lib/supabase/server";
import { navGroupsCookieName, parseGroupsCookie } from "@/components/dashboard/nav-groups";
import { DashboardShell } from "@/components/dashboard/shell";
import { EmailComposeHost } from "@/industries/_shared/features/email/components/email-compose-host";
import { RouteProgress } from "@/components/ui/route-progress";
import { AIAssistantProvider } from "@/contexts/ai-assistant-context";
import { SettingsModalProvider } from "@/contexts/settings-modal-context";
import { GlobalSearchProvider } from "@/contexts/global-search-context";
import { getIndustrySidebarItems, getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { isAssistantEnabled, requireOrcaAccess } from "@/lib/ai/flag";
import { canAccessList, resolveEffectiveBranch } from "@/lib/api/permissions";
import { isOffFunnelLeadList } from "@/lib/leads/list-funnel";
import { buildNavIndex } from "@/components/dashboard/search/build-nav-index";
import type { LeadList } from "@/types/database";

export default async function DashboardLayout({
  children,
  modal,
}: {
  children: React.ReactNode;
  // @modal parallel slot — the task-detail drawer (Round 2 slice A,
  // docs/IT-AGENCY-ROUND2-TASK-OBJECT-BRIEF.md §2). Empty (@modal/default.tsx
  // returns null) on every route that isn't an intercepted /tasks/[id] click.
  modal: React.ReactNode;
}) {
  const user = await getCachedUser();

  if (!user) redirect("/login");

  const tenantData = await getCurrentUserTenant();
  if (!tenantData) {
    // User is authenticated but has no tenant — don't redirect to /login (causes loop)
    return (
      <div className="flex min-h-screen items-center justify-center">
        <div className="text-center space-y-2">
          <h1 className="text-xl font-semibold">No Organization Found</h1>
          <p className="text-muted-foreground text-sm">
            Your account is not linked to any organization yet.
          </p>
        </div>
      </div>
    );
  }

  const maxBranches = tenantData.entitlements.maxBranches;
  const hasLeadLists = getFeatureAccess(tenantData.tenant.industry_id, FEATURES.LEAD_LISTS);
  const timeTrackingEnabled = getFeatureAccess(tenantData.tenant.industry_id, FEATURES.TIME_TRACKING);
  // Env flag AND tenants.ai_enabled (migration 174) — see src/lib/ai/flag.ts.
  // tenantData.tenant is already loaded above, so this is free (no extra query).
  const aiAssistantEnabled = isAssistantEnabled() && tenantData.tenant.ai_enabled;
  // Orca surface is OWNER ONLY for the first prod exposure (admin excluded) —
  // narrower than isLayoutAdmin, which also gates Leads Organise buckets and
  // must not be touched. See src/lib/ai/orca-access.ts.
  const isOrcaAvailable = aiAssistantEnabled && requireOrcaAccess(tenantData.role);

  const [formConfigs, branches, cookieStore, allLeadLists] = await Promise.all([
    getFormConfigsForTenant(tenantData.tenant.id),
    maxBranches > 1 ? getBranches(tenantData.tenant.id) : Promise.resolve([]),
    cookies(),
    hasLeadLists ? getLeadListsByTenant(tenantData.tenant.id) : Promise.resolve([]),
  ]);

  // Filter lead lists by caller's per-list access, then split staging vs pipeline
  const accessibleLists = (allLeadLists as LeadList[]).filter((l) =>
    canAccessList(
      tenantData.permissions,
      l.access as { mode: string; positionIds?: string[] },
      tenantData.positionId,
      l.id,
    )
  );
  const isLayoutAdmin = tenantData.role === "owner" || tenantData.role === "admin";
  // "All Leads" shows only the active funnel; off-funnel lists (Archived, Delete)
  // render as standalone top-level items in the LEADS section.
  const leadLists = accessibleLists.filter((l) => !l.is_staging && !isOffFunnelLeadList(l));
  // Archive/Delete lists are admin-only, same gate as staging buckets below
  const archiveLists = isLayoutAdmin
    ? accessibleLists
        .filter((l) => !l.is_staging && isOffFunnelLeadList(l))
        .sort((a, b) => a.sort_order - b.sort_order)
    : [];
  // Leads Organise staging buckets are admin-only; counselors/viewers never see them in the nav
  const stagingLists = isLayoutAdmin ? accessibleLists.filter((l) => !!l.is_staging) : [];

  const industrySidebarItems = getIndustrySidebarItems(
    tenantData.tenant.industry_id,
    tenantData.role,
    tenantData.permissions,
    tenantData.entitlements as unknown as Record<string, unknown>,
  );
  const allowedNavKeys =
    tenantData.permissions.allowedNavKeys === null
      ? null
      : [...tenantData.permissions.allowedNavKeys];

  const inboxBlocked = tenantData.permissions.inboxBlocked; // EDGEX-306: allowedNavKeys alone can't say this

  const branchCookieVal = cookieStore.get("edgex_branch")?.value ?? null;
  const selectedBranchId = resolveEffectiveBranch(
    branchCookieVal,
    branches.map((b) => b.id),
  );

  const navIndex = buildNavIndex({
    industrySidebarItems,
    leadLists: [...leadLists, ...archiveLists],
    stagingLists,
    allowedNavKeys,
    inboxBlocked,
    industryId: tenantData.tenant.industry_id ?? null,
    role: tenantData.role,
    // Two distinct inputs now: the raw AI flag (env + tenant grant) drives the
    // settings-tab gate (isSettingsAdmin stays owner-or-admin), while
    // isOrcaAvailable is the narrower owner-only Orca gate. These used to be
    // the same value; #482 assumed that. Mirrors the /orca/* layout gate —
    // every Orca route 404s for a non-owner, so the ⌘K palette must not list them.
    aiAssistantEnabled,
    isOrcaAvailable,
  });

  return (
    <AIAssistantProvider>
      <SettingsModalProvider
        tenant={tenantData.tenant}
        role={tenantData.role}
        industryId={tenantData.tenant.industry_id ?? null}
        aiAssistantEnabled={aiAssistantEnabled}
      >
        <GlobalSearchProvider
          navIndex={navIndex}
          currentUserId={user.id}
          archivedLookupEnabled={getFeatureAccess(tenantData.tenant.industry_id, FEATURES.ARCHIVED_LOOKUP)}
        >
          <DashboardShell
            user={user}
            tenant={tenantData.tenant}
            role={tenantData.role}
            positionName={tenantData.positionName}
            positionSlug={tenantData.positionSlug}
            formConfigs={formConfigs.map((f) => ({ name: f.name, slug: f.slug }))}
            industrySidebarItems={industrySidebarItems}
            allowedNavKeys={allowedNavKeys}
            inboxBlocked={inboxBlocked}
            branches={branches}
            maxBranches={maxBranches}
            userBranchId={tenantData.branchId}
            leadScope={tenantData.permissions.leadScope}
            selectedBranchId={selectedBranchId}
            leadLists={leadLists}
            stagingLists={stagingLists}
            archiveLists={archiveLists}
            aiAssistantEnabled={aiAssistantEnabled}
            timeTrackingEnabled={timeTrackingEnabled}
            initialNavGroups={parseGroupsCookie(cookieStore.get(navGroupsCookieName(tenantData.tenant.id))?.value)}
          >
            {children}
            {modal}
            <RouteProgress />
          </DashboardShell>
          {/* EDGEX-238: one EdgeX email pop-up for every Email button (education tenants; mailto elsewhere). */}
          <EmailComposeHost industryId={tenantData.tenant.industry_id} currentUserId={user.id} enabled={getFeatureAccess(tenantData.tenant.industry_id, FEATURES.EMAIL)} />
        </GlobalSearchProvider>
      </SettingsModalProvider>
    </AIAssistantProvider>
  );
}
