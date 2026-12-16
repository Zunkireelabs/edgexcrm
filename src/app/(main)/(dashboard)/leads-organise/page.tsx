import { redirect } from "next/navigation";
import { getCurrentUserTenant, getLeadListsByTenant } from "@/lib/supabase/queries";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { canAccessList } from "@/lib/api/permissions";
import { isNewLeadsStage } from "@/lib/leads/master-exclusion";
import { createServiceClient } from "@/lib/supabase/server";
import type { LeadList } from "@/types/database";
import { PageTitle } from "@/components/ui/page-title";
import { StatusDot } from "@/components/ui/status-dot";
import { ListBox, ListRow } from "@/components/ui/list-row";

export default async function LeadsOrganisePage() {
  const tenantData = await getCurrentUserTenant();
  if (!tenantData) redirect("/login");

  // Admin/manager only
  const isAdmin = tenantData.role === "owner" || tenantData.role === "admin";
  if (!isAdmin) redirect("/dashboard");

  const hasLeadLists = getFeatureAccess(tenantData.tenant.industry_id, FEATURES.LEAD_LISTS);
  if (!hasLeadLists) redirect("/dashboard");

  const allLists = await getLeadListsByTenant(tenantData.tenant.id);
  const stagingLists = (allLists as LeadList[]).filter(
    // EDGEX-281: education's New Leads is a stage of All leads, not an Organize card.
    (l) => l.is_staging && !isNewLeadsStage(tenantData.tenant.industry_id, l) && canAccessList(
      tenantData.permissions,
      l.access as { mode: string; positionIds?: string[] },
      tenantData.positionId,
      l.id,
    )
  );

  if (stagingLists.length === 0) redirect("/leads");

  // Get lead counts for each staging list
  const supabase = await createServiceClient();
  const excludeOtherType = tenantData.tenant.industry_id === "education_consultancy";
  const counts = await Promise.all(
    stagingLists.map(async (list) => {
      let query = supabase
        .from("leads")
        .select("id", { count: "exact", head: true })
        .eq("tenant_id", tenantData.tenant.id)
        .eq("list_id", list.id)
        .is("deleted_at", null)
        .is("converted_at", null);
      if (excludeOtherType) query = query.not("tags", "cs", '{"other"}');
      const { count } = await query;
      return { id: list.id, count: count ?? 0 };
    })
  );
  const countMap = Object.fromEntries(counts.map((c) => [c.id, c.count]));

  return (
    <div className="space-y-6">
      <PageTitle description="Staging lists where imported leads land. Route chunks into the live pipeline.">Leads Organize</PageTitle>

      <ListBox>
        {stagingLists.map((list) => (
          <ListRow
            key={list.id}
            href={`/leads-organise/${list.slug}`}
            prefetch={false}
            title={list.name}
            status={<StatusDot tone="neutral">Staging</StatusDot>}
            details={`Staging list · ${countMap[list.id] ?? 0} leads`}
          />
        ))}
      </ListBox>
    </div>
  );
}
