import { isOwnerOrAdmin } from "@/lib/roles";
import { redirect, notFound } from "next/navigation";
import { getCurrentUserTenant, getApplicationActivity } from "@/lib/supabase/queries";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { createServiceClient } from "@/lib/supabase/server";
import { shouldRestrictToSelf } from "@/lib/api/permissions";
import { canManageApplicationForLead } from "@/lib/api/applications";
import { getLeadMembership, branchMemberIds } from "@/lib/leads/branch-membership";
import { isLeadCollaborator } from "@/lib/leads/collaborators";
import { ApplicationDetailPage } from "@/industries/education-consultancy/features/application-tracking/pages/application-detail";
import type { Application, ApplicationStage, Lead } from "@/types/database";

interface Props {
  params: Promise<{ id: string }>;
}

export default async function ApplicationDetailRoute({ params }: Props) {
  const { id } = await params;
  const tenantData = await getCurrentUserTenant();
  if (!tenantData) redirect("/login");
  if (!getFeatureAccess(tenantData.tenant.industry_id, FEATURES.APPLICATION_TRACKING)) notFound();

  const supabase = await createServiceClient();

  // Fetch application + stage join
  const { data: appData } = await supabase
    .from("applications")
    .select("*, leads!applications_lead_id_fkey(id,first_name,last_name,email), application_stages!applications_stage_id_fkey(id,name,slug,color,position,terminal_type,is_default)")
    .eq("id", id)
    .eq("tenant_id", tenantData.tenant.id)
    .is("deleted_at", null)
    .maybeSingle();

  if (!appData) notFound();
  const application = appData as unknown as Application;

  // Parent-lead scope guard (mirrors the PATCH/DELETE route in /api/v1/applications/[id]/route.ts)
  const { data: parentLeadData } = await supabase
    .from("leads")
    .select("id, assigned_to, branch_id")
    .eq("id", application.lead_id)
    .eq("tenant_id", tenantData.tenant.id)
    .is("deleted_at", null)
    .maybeSingle();

  if (!parentLeadData) notFound();
  const parentLead = parentLeadData as { id: string; assigned_to: string | null; branch_id: string | null };
  const membership = await getLeadMembership(supabase, tenantData.tenant.id, parentLead.id);

  // Collaborator VIEW bypass: a lead collaborator (ever-assigned, incl. reassigned
  // away) may READ the application even when own-scope and not currently assigned —
  // mirrors getApplicationWithAccess so the panel and this page agree. Edit/delete
  // stay gated below by canManageApplicationForLead (a collaborator gets neither).
  const isCollab = await isLeadCollaborator(supabase, tenantData.tenant.id, parentLead.id, tenantData.userId);

  // shouldRestrictToSelf guard
  if (
    !isCollab &&
    shouldRestrictToSelf(tenantData.permissions) &&
    !(
      parentLead.assigned_to === tenantData.userId ||
      membership.some((m) => m.assigned_to === tenantData.userId)
    )
  ) {
    notFound();
  }

  // requireLeadBranchAccess guard (replicated inline — reads only leadScope, branchId, userId)
  const leadScope = tenantData.permissions.leadScope;
  if (leadScope === "team" && !isCollab) {
    const branchId = tenantData.branchId ?? null;
    if (!branchId) {
      if (
        !membership.some((m) => m.assigned_to === tenantData.userId) &&
        parentLead.assigned_to !== tenantData.userId
      ) {
        notFound();
      }
    } else {
      // Mirror requireLeadBranchAccess (auth.ts) + the applications LIST scope: a
      // team-scoped manager may view any lead in their branch — via the
      // lead_branches roster, a direct branch_id, or a branch-member assignee.
      const branchMembers = await branchMemberIds(supabase, tenantData.tenant.id, branchId);
      const inBranch =
        membership.some((m) => m.branch_id === branchId) ||
        parentLead.branch_id === branchId ||
        (parentLead.assigned_to !== null && branchMembers.includes(parentLead.assigned_to));
      if (!inBranch) notFound();
    }
  }

  // Fetch all stages ordered by position (for the stepper)
  const { data: stagesData } = await supabase
    .from("application_stages")
    .select("*")
    .eq("tenant_id", tenantData.tenant.id)
    .order("position", { ascending: true });
  const stages = (stagesData ?? []) as ApplicationStage[];
  // Default pipeline: last-resort stage list when an application's own pipeline can't be resolved.
  const { data: defaultPipelineRow } = await supabase
    .from("application_pipelines")
    .select("id")
    .eq("tenant_id", tenantData.tenant.id)
    .eq("is_default", true)
    .maybeSingle();

  // Fetch the full lead row for the student rail (phone, city, intake_source, etc.)
  const { data: fullLeadData } = await supabase
    .from("leads")
    .select("*")
    .eq("id", application.lead_id)
    .eq("tenant_id", tenantData.tenant.id)
    .is("deleted_at", null)
    .maybeSingle();
  const fullLead = fullLeadData as Lead | null;

  // EDGEX-271: the lead's own status (name + colour) for the left column, so nobody has to open the lead to see it.
  const { data: leadStatusRow } = fullLead?.stage_id
    ? await supabase.from("pipeline_stages").select("name, color").eq("id", fullLead.stage_id).eq("tenant_id", tenantData.tenant.id).maybeSingle()
    : { data: null };
  const leadStatus = (leadStatusRow as { name: string; color: string | null } | null) ?? null;

  // Fetch activity timeline server-side
  const activityTimeline = await getApplicationActivity(id, tenantData.tenant.id).catch(() => []);

  return (
    <ApplicationDetailPage
      application={application}
      stages={stages}
      defaultPipelineId={(defaultPipelineRow as { id: string } | null)?.id ?? null}
      fullLead={fullLead}
      leadStatus={leadStatus}
      activityTimeline={activityTimeline}
      canEdit={canManageApplicationForLead(tenantData, parentLead)}
      canDelete={canManageApplicationForLead(tenantData, parentLead)}
      canManageFee={isOwnerOrAdmin(tenantData.role)}
      canOverrideProfileCheck={isOwnerOrAdmin(tenantData.role)}
      isOwner={tenantData.role === "owner"}
      currentUserId={tenantData.userId}
    />
  );
}
