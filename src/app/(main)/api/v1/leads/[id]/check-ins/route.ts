import { NextRequest } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { authenticateRequest, isOwnBranchContact } from "@/lib/api/auth";
import { canViewLead, type ViewableLead } from "@/lib/ai/tools/universal/lib/lead-visibility";
import { scopedClient } from "@/lib/supabase/scoped";
import {
  apiSuccess,
  apiUnauthorized,
  apiForbidden,
  apiNotFound,
  apiServiceUnavailable,
} from "@/lib/api/response";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";

interface RouteContext {
  params: Promise<{ id: string }>;
}

// GET /api/v1/leads/:id/check-ins — get all check-in notes for a specific lead
export async function GET(
  _request: NextRequest,
  context: RouteContext
) {
  const { id } = await context.params;

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!getFeatureAccess(auth.industryId, FEATURES.CHECK_IN)) return apiForbidden();

  const supabase = await createServiceClient();

  // Verify lead exists and belongs to tenant
  const { data: lead } = await supabase
    .from("leads")
    .select("id, assigned_to, branch_id, pipeline_id, list_id, tags")
    .eq("id", id)
    .eq("tenant_id", auth.tenantId)
    .is("deleted_at", null)
    .single();

  if (!lead) return apiNotFound("Lead");

  // Same rule as the lead page itself (GET /api/v1/leads/[id]).
  // Exception: walk-in "other" contacts are visible to any user in their branch.
  if (!isOwnBranchContact(auth, lead) && !(await canViewLead(await scopedClient(auth), auth, lead as ViewableLead))) {
    return apiNotFound("Lead");
  }

  // Fetch all check-in notes for this lead. meet_with_id = who the visitor met on
  // that visit (surfaced on the lead's Check-In History card).
  const { data, error } = await supabase
    .from("lead_notes")
    .select("id, content, created_at, user_email, user_id, meet_with_id")
    .eq("lead_id", id)
    .like("content", "[CHECK-IN]%")
    .order("created_at", { ascending: false });

  if (error) {
    return apiServiceUnavailable("Failed to fetch check-in history");
  }

  return apiSuccess(data || []);
}
