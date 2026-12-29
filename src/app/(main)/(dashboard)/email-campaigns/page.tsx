import { redirect, notFound } from "next/navigation";
import { getCurrentUserTenant } from "@/lib/supabase/queries";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { safeTimeZone } from "@/lib/email/outbound/tenant-time-zone";
import { isBulkEmailEnabledForTenant } from "@/lib/email/outbound/flag";
import { EmailCampaignsDashboard } from "@/industries/_shared/features/email-campaigns/ui/email-campaigns-dashboard";
import { PageContainer } from "@/components/ui/page-container";

export default async function EmailCampaignsRoute() {
  const tenantData = await getCurrentUserTenant();
  if (!tenantData) redirect("/login");
  if (!getFeatureAccess(tenantData.tenant.industry_id, FEATURES.EMAIL_CAMPAIGNS)) notFound();
  if (!(await isBulkEmailEnabledForTenant(tenantData.tenant.id))) notFound();

  const canSendEmail = tenantData.role === "owner" || tenantData.role === "admin";
  if (!canSendEmail) notFound();

  return (
    <PageContainer>
      <EmailCampaignsDashboard canSendEmail={canSendEmail}
        designs={getFeatureAccess(tenantData.tenant.industry_id, FEATURES.EMAIL_TEMPLATES)}
        timeZone={safeTimeZone(tenantData.tenant.timezone)}
      />
    </PageContainer>
  );
}
