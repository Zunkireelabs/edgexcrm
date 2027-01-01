import { redirect, notFound } from "next/navigation";
import { getCurrentUserTenant } from "@/lib/supabase/queries";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { isSmsEnabledForTenant } from "@/lib/sms/flag";
import { SmsDashboard } from "@/industries/_shared/features/sms/ui/sms-dashboard";
import { safeTimeZone } from "@/lib/email/outbound/tenant-time-zone";
import { PageContainer } from "@/components/ui/page-container";

export default async function SmsRoute() {
  const tenantData = await getCurrentUserTenant();
  if (!tenantData) redirect("/login");
  if (!getFeatureAccess(tenantData.tenant.industry_id, FEATURES.SMS)) notFound();
  if (!(await isSmsEnabledForTenant(tenantData.tenant.id))) notFound();
  if (!tenantData.permissions.canSendSms) notFound();

  return (
    <PageContainer>
      <SmsDashboard
        timeZone={safeTimeZone(tenantData.tenant.timezone)}
        canSendSms={tenantData.permissions.canSendSms}
        isAdmin={tenantData.role === "owner" || tenantData.role === "admin"}
      />
    </PageContainer>
  );
}
