import { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/api/auth";
import { apiSuccess, apiUnauthorized, apiForbidden, apiError, apiValidationError } from "@/lib/api/response";
import { createRequestLogger } from "@/lib/logger";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { resolveApplicationsScope } from "@/industries/education-consultancy/features/application-tracking/lib/applications-scope";
import { loadLeadApplicationSummaries, parseLeadIds } from "@/industries/education-consultancy/features/application-tracking/lib/lead-application-summaries";

// EDGEX-216: GET /api/v1/applications/by-leads?lead_ids=<uuid>,<uuid>,...
// Feeds the Leads list "Applications" column. Same access as the Applications page: the caller's scope comes
// from resolveApplicationsScope (own / branch / all) and the read goes through runApplicationsQuery, so a lead
// the caller can't see gets nothing back. Leads with no (visible) applications are simply absent from the answer.
export async function GET(request: NextRequest) {
  const log = createRequestLogger({ requestId: crypto.randomUUID(), method: "GET", path: "/api/v1/applications/by-leads" });

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!getFeatureAccess(auth.industryId, FEATURES.APPLICATION_TRACKING)) return apiForbidden();

  const parsed = parseLeadIds(new URL(request.url).searchParams.get("lead_ids"));
  if (!parsed.ok) return apiValidationError({ lead_ids: [parsed.error] });
  if (parsed.ids.length === 0) return apiSuccess({});

  const supabase = await createServiceClient();
  const userClient = await createClient();
  const resolved = await resolveApplicationsScope({ user: userClient, service: supabase }, auth);
  if (resolved.error) {
    // Fail closed AND say so: an empty scope here would otherwise read as "no applications".
    log.error({ tenantId: auth.tenantId, userId: auth.userId, error: resolved.error }, "own-scope lead visibility query failed");
    return apiError("DB_ERROR", "Failed to fetch applications", 500);
  }

  const result = await loadLeadApplicationSummaries({
    supabase,
    tenantId: auth.tenantId,
    industryId: auth.industryId,
    scope: resolved.scope,
    leadIds: parsed.ids,
  });
  if (!result.ok) {
    log.error({ tenantId: auth.tenantId, userId: auth.userId, error: result.error }, "lead application summaries query failed");
    return apiError("DB_ERROR", "Failed to fetch applications", 500);
  }
  return apiSuccess(result.data);
}
