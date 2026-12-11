import { NextRequest } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { authenticateRequest } from "@/lib/api/auth";
import { canViewLead, type ViewableLead } from "@/lib/ai/tools/universal/lib/lead-visibility";
import { scopedClient } from "@/lib/supabase/scoped";
import {
  apiSuccess,
  apiUnauthorized,
  apiNotFound,
  apiServiceUnavailable,
} from "@/lib/api/response";
import { createRequestLogger } from "@/lib/logger";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const requestId = crypto.randomUUID();
  const log = createRequestLogger({
    requestId,
    method: "GET",
    path: `/api/v1/leads/${id}/submissions`,
  });

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();

  const supabase = await createServiceClient();

  const { data: lead } = await supabase
    .from("leads")
    .select("id, assigned_to, branch_id, pipeline_id, list_id")
    .eq("id", id)
    .eq("tenant_id", auth.tenantId)
    .is("deleted_at", null)
    .single();

  if (!lead) return apiNotFound("Lead");

  // Same rule as the lead page itself (GET /api/v1/leads/[id]).
  if (!(await canViewLead(await scopedClient(auth), auth, lead as ViewableLead))) return apiNotFound("Lead");

  const { data, error } = await supabase
    .from("lead_submissions")
    .select("*")
    .eq("lead_id", id)
    .eq("tenant_id", auth.tenantId)
    .order("created_at", { ascending: true });

  if (error) {
    log.error({ err: error }, "Failed to fetch lead submissions");
    return apiServiceUnavailable("Failed to fetch lead submissions");
  }

  return apiSuccess(data || []);
}
