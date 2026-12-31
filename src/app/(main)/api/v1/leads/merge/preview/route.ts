import { NextRequest } from "next/server";
import { authenticateRequest, requireAdmin } from "@/lib/api/auth";
import { apiSuccess, apiUnauthorized, apiForbidden, apiNotFound, apiError, apiValidationError } from "@/lib/api/response";
import { validate, required, isUUID } from "@/lib/api/validation";
import { scopedClient } from "@/lib/supabase/scoped";
import { resolveUserNames } from "@/lib/supabase/queries";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { isFurtherAlong, mergedOwners, suggestKept, type FunnelList } from "@/lib/leads/merge-rules";

interface Row {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  phone: string | null;
  city: string | null;
  country: string | null;
  list_id: string | null;
  assigned_to: string | null;
  branch_id: string | null;
  created_at: string;
}

// GET /api/v1/leads/merge/preview?a=&b= — what the merge window shows for both leads (EDGEX-325). Owner/admin only.
// `stage`, `applications` and `consent_signed` are left out where the industry has no such feature.
export async function GET(request: NextRequest) {
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!requireAdmin(auth)) return apiForbidden();

  const params = Object.fromEntries(request.nextUrl.searchParams);
  const { valid, errors } = validate(params, { a: [required("a"), isUUID()], b: [required("b"), isUUID()] });
  if (!valid) return apiValidationError(errors);
  const ids = [params.a, params.b];

  const hasStages = getFeatureAccess(auth.industryId, FEATURES.LEAD_LISTS);
  const hasApplications = getFeatureAccess(auth.industryId, FEATURES.APPLICATION_TRACKING);
  const hasConsent = hasApplications || getFeatureAccess(auth.industryId, FEATURES.OFFERINGS);

  const db = await scopedClient(auth);
  const none = Promise.resolve({ data: [], error: null });
  const [leadsRes, listsRes, appsRes, consentRes] = await Promise.all([
    db.from("leads").select("id, first_name, last_name, email, phone, city, country, list_id, assigned_to, branch_id, created_at").in("id", ids).is("deleted_at", null),
    db.from("lead_lists").select("id, name, slug, sort_order, is_archive, is_staging"),
    hasApplications ? db.from("applications").select("lead_id").in("lead_id", ids).is("deleted_at", null) : none,
    hasConsent ? db.from("lead_consents").select("lead_id").in("lead_id", ids).eq("status", "signed").is("deleted_at", null) : none,
  ]);
  if (leadsRes.error || listsRes.error || appsRes.error || consentRes.error) return apiError("DB_ERROR", "Failed to load the leads", 500);

  const rows = (leadsRes.data ?? []) as unknown as Row[];
  const [a, b] = ids.map((id) => rows.find((r) => r.id === id));
  if (!a || !b || a.id === b.id) return apiNotFound("Lead");

  const lists = (listsRes.data ?? []) as unknown as (FunnelList & { name: string })[];
  const names = await resolveUserNames([a.assigned_to, b.assigned_to].filter((x): x is string => !!x));
  const stageName = (listId: string | null) => lists.find((l) => l.id === listId)?.name ?? null;
  const assigneeName = (userId: string | null) => (userId ? names.get(userId) ?? "a team member" : null);
  const on = (res: { data: unknown }, id: string) => ((res.data ?? []) as { lead_id: string }[]).filter((r) => r.lead_id === id).length;

  return apiSuccess({
    suggested_id: suggestKept(a, b, lists),
    leads: [a, b].map((lead) => {
      const other = lead === a ? b : a;
      const otherIsFurther = isFurtherAlong(other, lead, lists);
      const listId = otherIsFurther ? other.list_id : lead.list_id;
      const { assigned_to: assignee } = mergedOwners(lead, other, otherIsFurther);
      return {
        ...lead,
        ...(hasStages && { stage: stageName(lead.list_id) }),
        assignee: assigneeName(lead.assigned_to),
        ...(hasApplications && { applications: on(appsRes, lead.id) }),
        ...(hasConsent && { consent_signed: on(consentRes, lead.id) > 0 }),
        // What the one lead looks like if this one is kept (the same rule mergeLeads uses).
        result: { ...(hasStages && { stage: stageName(listId) }), assignee: assigneeName(assignee) },
      };
    }),
  });
}
