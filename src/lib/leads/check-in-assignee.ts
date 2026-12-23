// EDGEX-307: may this caller give this lead to this person at check-in? Run before anything is saved.
import { requireLeadAccess, type AuthContext } from "@/lib/api/auth";
import { canAccessPipeline } from "@/lib/api/permissions";
import { isFrontDesk } from "@/industries/_shared/features/check-in/front-desk";
import { isAssigneePermittedForStage } from "@/industries/education-consultancy/lead-assignment-by-stage";
import { getLeadMembership } from "@/lib/leads/branch-membership";
import { assignmentBranchTarget, branchMoveOnAssignment } from "@/lib/leads/branch-resolution";
import { isChainCaller, isChainTargetAllowed, isManagerTargetAllowed, isTeamScopedMember, managerHoldsLead, mayChangeAssignee } from "@/lib/leads/assign-rules";
import type { createServiceClient } from "@/lib/supabase/server";

type Db = Awaited<ReturnType<typeof createServiceClient>>;
export type AssigneeRefusal = { status: 403 } | { status: 422; message: string };

export async function checkInAssigneeRefusal(
  db: Db,
  auth: AuthContext,
  input: {
    lead: { id: string; assigned_to: string | null; branch_id: string | null; pipeline_id: string };
    assigneeId: string;
    /** Slug of the Stage the lead ends up in. */
    stageSlug: string | null;
  },
): Promise<AssigneeRefusal | null> {
  const { lead, assigneeId, stageSlug } = input;
  const replacing = lead.assigned_to != null;
  // A lead with nobody: front desk only. Replacing someone: the lead page's own rules.
  if (!replacing && !isFrontDesk(auth.permissions.baseTier, auth.positionSlug)) return { status: 403 };
  if (replacing) {
    const membership = await getLeadMembership(db, auth.tenantId, lead.id);
    if (
      !canAccessPipeline(auth.permissions, lead.pipeline_id) ||
      !requireLeadAccess(auth, lead, membership) ||
      !mayChangeAssignee(auth) ||
      (isTeamScopedMember(auth) && !managerHoldsLead(auth, lead, membership))
    ) {
      return { status: 403 };
    }
  }

  const { data } = await db
    .from("tenant_users")
    .select("branch_id, role, suspended_at, positions(slug)")
    .eq("tenant_id", auth.tenantId)
    .eq("user_id", assigneeId)
    .maybeSingle();
  const row = data as unknown as {
    branch_id: string | null;
    role: string | null;
    suspended_at: string | null;
    positions: { slug: string } | { slug: string }[] | null;
  } | null;
  if (!row) return { status: 422, message: "Assigned user is not a member of this tenant" };
  if (row.suspended_at) return { status: 422, message: "Assigned user is suspended" };
  const position = Array.isArray(row.positions) ? row.positions[0] : row.positions;
  const target = {
    branchId: row.branch_id ?? null,
    role: row.role ?? null,
    // A position-less "staff" member is the old counselor, as in applyLeadPatch.
    positionSlug: position?.slug ?? (row.role === "staff" ? "counselor" : null),
  };

  if (replacing) {
    if (isTeamScopedMember(auth) && !isManagerTargetAllowed(auth, target)) return { status: 403 };
    if (isChainCaller(auth) && !isChainTargetAllowed(auth, target)) return { status: 403 };
  }

  const isTargetAdmin = target.role === "admin" || target.role === "owner";
  const picksOwnBranch = auth.permissions.baseTier === "member" && ["branch-manager", "lead-executive"].includes(auth.positionSlug ?? "");
  if (picksOwnBranch && auth.branchId && target.branchId !== auth.branchId && !isTargetAdmin) {
    return { status: 422, message: "Pick someone from your own branch" };
  }

  const stageRule = { stageSlug, assigneeId, assigneeRole: isTargetAdmin ? "admin" : target.role, assigneeSlug: target.positionSlug };
  if (isAssigneePermittedForStage(stageRule)) return null;
  // The manager of the branch the lead ENDS UP in may hold it at any stage.
  const moveTo = branchMoveOnAssignment(lead.branch_id, await assignmentBranchTarget(db, auth.tenantId, assigneeId));
  const branchId = moveTo ?? lead.branch_id;
  if (branchId) {
    const { data: branch } = await db.from("branches").select("manager_user_id").eq("id", branchId).maybeSingle();
    const branchManagerId = (branch as { manager_user_id?: string | null } | null)?.manager_user_id ?? null;
    if (isAssigneePermittedForStage({ ...stageRule, branchManagerId })) return null;
  }
  return { status: 422, message: `Assignee is not permitted for the "${stageSlug ?? "selected"}" stage` };
}
