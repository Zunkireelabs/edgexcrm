import { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/api/auth";
import { apiForbidden, apiNotFound, apiSuccess, apiUnauthorized, apiValidationError } from "@/lib/api/response";
import { shouldRestrictToSelf } from "@/lib/api/permissions";
import { shouldLeadBeVisibleToAssignee } from "@/lib/leads/branch-membership";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { resolveNoReplySender } from "@/lib/email/no-reply-sender";
import { loadSenderName, loadTemplateValues } from "@/lib/email/template-send";
import { scopedClient } from "@/lib/supabase/scoped";

/**
 * GET /api/v1/email/template-values?lead_id=… : the {{placeholder}} values the ready-made emails use for this lead (name, latest
 * application's university / course / country / intake, counsellor, company). The New email pop-up shows them in the Preview, so
 * the Preview matches the sent email. Same gates as the send: authenticated, education (ready emails), a lead the user may see.
 * Values only: no lead id, stage, tags or notes.
 */
export async function GET(request: NextRequest) {
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!getFeatureAccess(auth.industryId, FEATURES.EMAIL_TEMPLATES)) return apiForbidden();

  const leadId = new URL(request.url).searchParams.get("lead_id");
  if (!leadId) return apiValidationError({ lead_id: ["lead_id is required"] });

  const db = await scopedClient(auth);
  if (shouldRestrictToSelf(auth.permissions)) {
    const visible = await shouldLeadBeVisibleToAssignee(db.raw(), auth.tenantId, leadId, auth.userId);
    if (!visible) return apiForbidden();
  }
  const { data: lead } = await db.from("leads").select("id").eq("id", leadId).is("deleted_at", null).maybeSingle<{ id: string }>();
  if (!lead) return apiNotFound("Lead");

  const noReply = await resolveNoReplySender(auth.tenantId);
  const { values, facts } = await loadTemplateValues(db, leadId, noReply?.sender.name ?? "");
  const name = await loadSenderName(auth.userId);
  return apiSuccess({ values, facts, sender: { name } });
}
