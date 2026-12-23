// Who may change a lead's assignee, and to whom. Moved out of applyLeadPatch (EDGEX-307) so check-in follows the same rules.
import type { AuthContext } from "@/lib/api/auth";
import { isAdminAssignmentTarget, isLeadInManagerBranch } from "@/lib/leads/branch-assign-policy";
import type { LeadMembership } from "@/lib/leads/branch-membership";
import { ASSIGN_CHAIN_POSITIONS, assignableTargetSlugs } from "@/industries/education-consultancy/lead-assignment-chain";

/** A plain member needs canAssignLeads to set the assignee; a team-scoped one (branch manager) is guarded below. */
export function mayChangeAssignee(auth: AuthContext): boolean {
  const p = auth.permissions;
  return p.baseTier !== "member" || p.leadScope === "team" || !!p.canAssignLeads;
}

export function isTeamScopedMember(auth: AuthContext): boolean {
  return auth.permissions.leadScope === "team" && auth.permissions.baseTier === "member";
}

/** §4.2: a branch manager may only assign a lead their branch holds. */
export function managerHoldsLead(
  auth: AuthContext,
  lead: { branch_id: string | null; assigned_to: string | null },
  membership: LeadMembership,
): boolean {
  return isLeadInManagerBranch(lead, membership.some((m) => m.branch_id === auth.branchId), auth.branchId, auth.branchMemberIds);
}

/** ...and only to someone in that branch (or an education admin, who has none). */
export function isManagerTargetAllowed(auth: AuthContext, target: { branchId: string | null; role: string | null }): boolean {
  return target.branchId === auth.branchId || isAdminAssignmentTarget(auth.industryId, target.role);
}

/** An education chain position without admin or team scope. */
export function isChainCaller(auth: AuthContext): boolean {
  return (
    auth.industryId === "education_consultancy" &&
    auth.positionSlug != null &&
    ASSIGN_CHAIN_POSITIONS.has(auth.positionSlug) &&
    auth.permissions.baseTier === "member" &&
    auth.permissions.leadScope !== "team"
  );
}

export function isChainTargetAllowed(
  auth: AuthContext,
  target: { branchId: string | null; role: string | null; positionSlug: string | null },
  slugs: string[] = assignableTargetSlugs(auth.positionSlug),
): boolean {
  if (isAdminAssignmentTarget(auth.industryId, target.role)) return true;
  const okBranch = auth.branchId == null || target.branchId === auth.branchId;
  return !!target.positionSlug && slugs.includes(target.positionSlug) && okBranch;
}
