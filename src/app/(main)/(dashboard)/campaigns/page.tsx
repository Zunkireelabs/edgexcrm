import { redirect, notFound } from "next/navigation";
import { getCurrentUserTenant } from "@/lib/supabase/queries";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { CampaignsList } from "@/industries/education-consultancy/features/campaigns/ui/campaigns-list";
import { PageTitle } from "@/components/ui/page-title";

export default async function CampaignsRoute() {
  const tenantData = await getCurrentUserTenant();
  if (!tenantData) redirect("/login");
  if (!getFeatureAccess(tenantData.tenant.industry_id, FEATURES.CAMPAIGNS)) notFound();
  if (tenantData.role !== "owner" && tenantData.role !== "admin") redirect("/dashboard");

  return (
    <div className="flex flex-col gap-6 p-6">
      <PageTitle description="Prediction leaderboards and engagement campaigns.">Campaigns</PageTitle>
      <CampaignsList />
    </div>
  );
}
