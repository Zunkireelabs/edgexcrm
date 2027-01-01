// The checks /send and /schedule share: a campaign that could not be sent now cannot be scheduled either.
import type { AuthContext } from "@/lib/api/auth";
import { apiError, apiValidationError } from "@/lib/api/response";
import { leadQueryScope } from "@/lib/api/permissions";
import { POSITION_ROUTE_MAP } from "@/industries/education-consultancy/features/new-leads-triage/position-routing";
import { designProblem } from "./blast-design";
import type { TemplateWords } from "@/lib/email/template-words";

export function hasFullLeadAccess(auth: AuthContext): boolean {
  const poolSlug =
    auth.industryId === "education_consultancy" && auth.positionSlug && auth.branchId
      ? (POSITION_ROUTE_MAP[auth.positionSlug] ?? null)
      : null;
  const scope = leadQueryScope(auth.permissions, auth.userId, auth.branchId, poolSlug);
  return !scope.restrictToSelf && !scope.branchId;
}

/** null = ready to go; otherwise the response to return. */
export function blastNotReady(
  auth: AuthContext,
  blast: { subject_template: string; body_template: string; design?: TemplateWords | null }
): Response | null {
  if (!blast.subject_template.trim() || (!blast.design && !blast.body_template.trim())) {
    return apiValidationError({ body: ["Campaign subject and body must not be empty before sending"] });
  }
  const problem = blast.design ? designProblem(blast.subject_template, blast.design) : null;
  if (problem) return apiValidationError({ design: [problem] });
  if (!hasFullLeadAccess(auth)) {
    return apiError(
      "RESTRICTED_SENDER_SCOPE",
      "Only a sender with full (unrestricted) lead access can send a campaign — this account's lead visibility is scoped.",
      422
    );
  }
  return null;
}
