import { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/api/auth";
import { apiForbidden, apiNotFound, apiSuccess, apiUnauthorized } from "@/lib/api/response";
import { shouldRestrictToSelf } from "@/lib/api/permissions";
import { shouldLeadBeVisibleToAssignee } from "@/lib/leads/branch-membership";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { resolveTenantTemplateBrand } from "@/lib/email/template-brand";
import { loadTemplateValues, resolveSignatureName } from "@/lib/email/template-send";
import { scopedClient } from "@/lib/supabase/scoped";

/**
 * GET /api/v1/email/template-values?lead_id=… (lead_id optional: without it only the brand, company and sender come back) : the {{placeholder}} values the ready-made emails use for this lead (name, latest
 * application's university / course / country / intake, counsellor, company). The New email pop-up shows them in the Preview, so
 * the Preview matches the sent email. Same gates as the send: authenticated, education (ready emails), a lead the user may see.
 * Values only: no lead id, stage, tags or notes.
 */
export async function GET(request: NextRequest) {
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!getFeatureAccess(auth.industryId, FEATURES.EMAIL_TEMPLATES)) return apiForbidden();

  // The look of a designed email / a light reply for ANY sender (the user's own Gmail included): resolved server-side from the
  // tenant's email settings, with defaults when nothing is set. Footer-printed values only (name, logo, colours, help address,
  // mailing address): nothing a recipient doesn't already see.
  const { brand, mailingAddress } = await resolveTenantTemplateBrand(auth.tenantId);
  // EDGEX-214: ?sign_as=<user id> (owner only, same checks as the send) so the Preview signature matches what is sent.
  const dbForSig = await scopedClient(auth);
  const signAs = new URL(request.url).searchParams.get("sign_as");
  const sig = await resolveSignatureName(auth, dbForSig, signAs);
  if (sig instanceof Response) return sig;
  const sender = { name: sig.name };

  // No lead (a reply on a contact's thread): just the brand, the company name and the sender.
  const leadId = new URL(request.url).searchParams.get("lead_id");
  if (!leadId) return apiSuccess({ values: { company: brand.name }, facts: {}, sender, brand, mailing_address: mailingAddress });

  const db = await scopedClient(auth);
  if (shouldRestrictToSelf(auth.permissions)) {
    const visible = await shouldLeadBeVisibleToAssignee(db.raw(), auth.tenantId, leadId, auth.userId);
    if (!visible) return apiForbidden();
  }
  const { data: lead } = await db.from("leads").select("id").eq("id", leadId).is("deleted_at", null).maybeSingle<{ id: string }>();
  if (!lead) return apiNotFound("Lead");

  const { values, facts } = await loadTemplateValues(db, leadId, brand.name);
  return apiSuccess({ values, facts, sender, brand, mailing_address: mailingAddress });
}
