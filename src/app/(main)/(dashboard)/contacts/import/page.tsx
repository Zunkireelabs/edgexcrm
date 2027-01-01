import { notFound, redirect } from "next/navigation";
import { getCurrentUserTenant } from "@/lib/supabase/queries";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { loadImportOptions } from "@/industries/education-consultancy/features/lead-import/server/options";
import { ImportPage } from "@/industries/education-consultancy/features/lead-import/ui/import-page";

// Thin shell: the gate lives here (industry + owner/admin), the UI lives in the feature folder.
export default async function Page() {
  const tenantData = await getCurrentUserTenant();
  if (!tenantData) redirect("/login");
  if (!getFeatureAccess(tenantData.tenant.industry_id, FEATURES.LEAD_IMPORT)) notFound();
  if (tenantData.role !== "owner" && tenantData.role !== "admin") notFound();
  return <ImportPage kind="contact" options={await loadImportOptions(tenantData.tenant.id)} ownBranchId={tenantData.branchId} />;
}
