import { NextRequest } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { authenticateRequest } from "@/lib/api/auth";
import { canViewLead, type ViewableLead } from "@/lib/ai/tools/universal/lib/lead-visibility";
import { scopedClient } from "@/lib/supabase/scoped";
import { apiSuccess, apiUnauthorized, apiForbidden, apiNotFound } from "@/lib/api/response";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { checkLeadProfileCompleteness } from "@/lib/leads/profile-completeness";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * Read-only "is this student's profile complete enough to create an application?" — the same rule
 * (checkLeadProfileCompleteness) the create-application APIs enforce at save time. The Add
 * Application screens call this up front so a missing item is shown BEFORE the user fills the
 * form, not as a small message after pressing Add. The create APIs still enforce the rule.
 */
export async function GET(_request: NextRequest, context: RouteContext) {
  const { id } = await context.params;

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!getFeatureAccess(auth.industryId, FEATURES.APPLICATION_TRACKING)) return apiForbidden();

  const supabase = await createServiceClient();

  // Lead must exist in this tenant and not be deleted.
  const { data: lead } = await supabase
    .from("leads")
    .select("id, assigned_to, branch_id, pipeline_id, list_id")
    .eq("id", id)
    .eq("tenant_id", auth.tenantId)
    .is("deleted_at", null)
    .single();

  if (!lead) return apiNotFound("Lead");
  const leadRow = lead as ViewableLead;

  // Same rule as the lead page itself (GET /api/v1/leads/[id]) — collaborators included.
  if (!(await canViewLead(await scopedClient(auth), auth, leadRow))) return apiNotFound("Lead");

  const result = await checkLeadProfileCompleteness(supabase, auth.tenantId, id);
  return apiSuccess({ complete: result.complete, missing: result.missing, total: result.total, filled: result.filled });
}
