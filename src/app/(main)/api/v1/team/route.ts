import { authenticateRequest, requireAdmin, invalidateAuthCache } from "@/lib/api/auth";
import { canSeeNav, deriveRole, resolvePermissions, normalizeRole, positionPermissionsFromEmbed } from "@/lib/api/permissions";
import type { PositionPermissions } from "@/lib/api/permissions";
import { scopedClient } from "@/lib/supabase/scoped";
import {
  apiSuccess,
  apiUnauthorized,
  apiForbidden,
  apiValidationError,
  apiServiceUnavailable,
  apiNotFound,
} from "@/lib/api/response";
import { createAuditLog, emitEvent } from "@/lib/api/audit";
import { createRequestLogger } from "@/lib/logger";

export async function GET(request: Request) {
  const requestId = crypto.randomUUID();
  const log = createRequestLogger({
    requestId,
    method: "GET",
    path: "/api/v1/team",
  });

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();

  // Flat task-assignment model: any tenant member may resolve the roster to pick a
  // task assignee, regardless of lead-assignment permissions. `minimal=1` returns
  // only {user_id, name} — no role/position/hourly-rate — so it's safe to skip the
  // canSeeNav/canAssignLeads gate below for this reduced projection.
  const minimal = new URL(request.url).searchParams.get("minimal") === "1";

  // The Org Structure page needs /team nav; the lead assignee dropdowns ALSO read this
  // roster, so a member who can assign leads may fetch it even without the /team nav item
  // (e.g. a Lead TeleCaller whose nav omits /team but has canAssignLeads).
  if (!minimal && !canSeeNav(auth.permissions, "/team") && !auth.permissions.canAssignLeads) {
    return apiForbidden();
  }

  // Migrated to scopedClient — auto-injects `.eq("tenant_id", auth.tenantId)`.
  // See CLAUDE.md § Hardening discipline.
  const db = await scopedClient(auth);

  const { data: membersRaw, error } = await db
    .from("tenant_users")
    .select(
      "id, user_id, role, position_id, branch_id, default_hourly_rate, cost_rate, created_at, suspended_at, positions(permissions, name)"
    )
    .order("created_at", { ascending: true });

  if (error) {
    log.error({ err: error }, "Failed to fetch team members");
    return apiServiceUnavailable("Failed to fetch team members");
  }

  // Row-type inference is dropped by scopedClient.select; cast here.
  const members = (membersRaw ?? []) as unknown as Array<{
    id: string;
    user_id: string;
    role: string;
    position_id: string | null;
    branch_id: string | null;
    default_hourly_rate: number | null;
    cost_rate: number | null;
    created_at: string;
    suspended_at: string | null;
    positions: { permissions: PositionPermissions | null; name: string | null } | { permissions: PositionPermissions | null; name: string | null }[] | null;
  }>;

  // cost_rate is staff-cost information (what the agency pays, not what it bills) —
  // stricter than default_hourly_rate: only admins/owners ever see it, even though
  // any member who can see /team sees billing rates.
  const isAdmin = requireAdmin(auth);

  // Fetch user emails + names from auth.users — uses raw() escape hatch since
  // auth.admin is a service-only API not covered by the tenant scope.
  // perPage:1000 future-proofs against silent truncation as the tenant grows.
  const { data: authData } = await db.raw().auth.admin.listUsers({ perPage: 1000 });
  const userMap = new Map<string, string>();
  const nameMap = new Map<string, string | null>();
  for (const u of authData?.users || []) {
    userMap.set(u.id, u.email || "");
    const meta = u.user_metadata as Record<string, unknown> | undefined;
    nameMap.set(u.id, (meta?.name ?? meta?.full_name ?? null) as string | null);
  }

  if (minimal) {
    // Round 2 slice E §3.7 — a suspended member can't log in, so they must
    // not appear in the @-mention / assignee roster that feeds ⌘K and
    // MemberPicker. Only in this reduced projection: the full roster below
    // still lists suspended members for admin management (Team UI shows them
    // greyed out, not removed).
    const roster = members
      .filter((m) => !m.suspended_at)
      .map((m) => ({
        user_id: m.user_id,
        name: nameMap.get(m.user_id) || userMap.get(m.user_id) || "Unknown",
      }));
    return apiSuccess(roster);
  }

  const enriched = members.map((m) => {
    // Position is the source of truth for assignability — resolve it, don't read legacy `role`.
    const normalizedRole = normalizeRole(m.role as string);
    const { canEditLeads } = resolvePermissions(normalizedRole, positionPermissionsFromEmbed(m.positions));
    const positionData = Array.isArray(m.positions) ? m.positions[0] : m.positions;
    return {
      id: m.id,
      user_id: m.user_id,
      role: normalizedRole,
      position_id: m.position_id,
      branch_id: m.branch_id,
      name: nameMap.get(m.user_id) ?? null,
      email: userMap.get(m.user_id) || "Unknown",
      default_hourly_rate: m.default_hourly_rate,
      cost_rate: isAdmin ? m.cost_rate : null,
      created_at: m.created_at,
      suspended_at: m.suspended_at,
      canEditLeads,
      position_name: positionData?.name ?? null,
    };
  });

  return apiSuccess(enriched);
}

export async function DELETE(request: Request) {
  const requestId = crypto.randomUUID();
  const log = createRequestLogger({
    requestId,
    method: "DELETE",
    path: "/api/v1/team",
  });

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!requireAdmin(auth)) return apiForbidden();

  let body: { user_id: string };
  try {
    body = await request.json();
  } catch {
    return apiServiceUnavailable("Invalid JSON body");
  }

  if (!body.user_id) {
    return apiServiceUnavailable("user_id is required");
  }

  // Cannot remove yourself
  if (body.user_id === auth.userId) {
    return apiForbidden();
  }

  // Migrated to scopedClient. The `.eq("user_id", body.user_id)`
  // below is the required additional filter — without it the wrapper
  // would delete every tenant_users row for the tenant.
  const db = await scopedClient(auth);

  const { error } = await db
    .from("tenant_users")
    .delete()
    .eq("user_id", body.user_id);

  if (error) {
    log.error({ err: error }, "Failed to remove team member");
    return apiServiceUnavailable("Failed to remove team member");
  }

  invalidateAuthCache(); // EDGEX-248: removal can change other managers' branchMemberIds
  log.info({ userId: body.user_id }, "Team member removed");
  return apiSuccess({ user_id: body.user_id, removed: true });
}

export async function PATCH(request: Request) {
  const requestId = crypto.randomUUID();
  const log = createRequestLogger({
    requestId,
    method: "PATCH",
    path: "/api/v1/team",
  });

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!requireAdmin(auth)) return apiForbidden();

  let body: {
    user_id: string;
    default_hourly_rate?: number | null;
    cost_rate?: number | null;
    position_id?: string | null;
    branch_id?: string | null;
    // true = suspend (block login, keep the tenant_users row + name resolution
    // everywhere it already surfaces), false = unsuspend. Migration 220.
    suspend?: boolean;
  };
  try {
    body = await request.json();
  } catch {
    return apiServiceUnavailable("Invalid JSON body");
  }

  if (!body.user_id) {
    return apiServiceUnavailable("user_id is required");
  }

  if (
    body.default_hourly_rate !== undefined &&
    body.default_hourly_rate !== null &&
    (typeof body.default_hourly_rate !== "number" || body.default_hourly_rate < 0)
  ) {
    return apiServiceUnavailable("default_hourly_rate must be a non-negative number or null");
  }

  if (
    body.cost_rate !== undefined &&
    body.cost_rate !== null &&
    (typeof body.cost_rate !== "number" || body.cost_rate < 0)
  ) {
    return apiServiceUnavailable("cost_rate must be a non-negative number or null");
  }

  const db = await scopedClient(auth);

  const { data: existingMember } = await db
    .from("tenant_users")
    .select("id, role, suspended_at")
    .eq("user_id", body.user_id)
    .maybeSingle();

  if (!existingMember) return apiNotFound("Team member");

  const currentMember = existingMember as unknown as { id: string; role: string; suspended_at: string | null };

  const patch: Record<string, unknown> = {};

  if (body.suspend !== undefined) {
    // Cannot suspend yourself — mirrors the self-lockout guard below for
    // position changes; a blocked admin couldn't undo it.
    if (body.user_id === auth.userId) return apiForbidden();

    if (body.suspend) {
      // Owner tier must be demoted before suspension, not suspended directly
      // — mirrors "Owner tier is never assignable" / the last-owner guard
      // further down; an owner account should never silently lose access.
      if (currentMember.role === "owner") return apiForbidden();
      patch.suspended_at = new Date().toISOString();
      patch.suspended_by = auth.userId;
    } else {
      patch.suspended_at = null;
      patch.suspended_by = null;
    }
  }

  if (body.default_hourly_rate !== undefined) {
    patch.default_hourly_rate = body.default_hourly_rate;
  }

  if (body.cost_rate !== undefined) {
    patch.cost_rate = body.cost_rate;
  }

  if (body.position_id !== undefined) {
    if (body.position_id === null) {
      // Clearing a position is a future Phase 4 concern; reject for now
      return apiValidationError({ position_id: ["position_id cannot be set to null via this endpoint"] });
    }

    // Fetch the position (must belong to same tenant)
    const { data: positionData } = await db
      .from("positions")
      .select("*")
      .eq("id", body.position_id)
      .maybeSingle();

    if (!positionData) return apiNotFound("Position");

    const position = positionData as unknown as {
      id: string;
      base_tier: "owner" | "admin" | "member";
      permissions: PositionPermissions;
    };

    // Owner tier is never assignable
    if (position.base_tier === "owner") {
      return apiForbidden();
    }

    const newRole = deriveRole(position.base_tier, position.permissions.leadScope);

    // Self-lockout guard: can't change own access below admin
    if (body.user_id === auth.userId && newRole !== "owner" && newRole !== "admin") {
      return apiForbidden();
    }

    // Last-owner guard: can't demote the last owner
    if (currentMember.role === "owner" && newRole !== "owner") {
      const { data: owners } = await db
        .raw()
        .from("tenant_users")
        .select("id")
        .eq("tenant_id", auth.tenantId)
        .eq("role", "owner");
      if ((owners ?? []).length <= 1) {
        return apiForbidden();
      }
    }

    patch.position_id = body.position_id;
    patch.role = newRole;
  }

  if (body.branch_id !== undefined) {
    if (body.branch_id === null) {
      patch.branch_id = null;
    } else {
      const { data: branchData } = await db
        .from("branches")
        .select("id")
        .eq("id", body.branch_id)
        .maybeSingle();
      if (!branchData) return apiNotFound("Branch");
      patch.branch_id = body.branch_id;
    }
  }

  if (Object.keys(patch).length === 0) {
    return apiNotFound("Team member"); // nothing to update
  }

  const { data: updated, error } = await db
    .from("tenant_users")
    .update(patch)
    .eq("user_id", body.user_id)
    .select("id, user_id, role, position_id, branch_id, default_hourly_rate, cost_rate, created_at, suspended_at")
    .single();

  if (error) {
    log.error({ err: error }, "Failed to update team member");
    return apiServiceUnavailable("Failed to update team member");
  }
  invalidateAuthCache(); // EDGEX-248: role/position/branch/suspension feed AuthContext (branch moves hit other managers too)

  if (body.position_id !== undefined) {
    Promise.all([
      createAuditLog({
        tenantId: auth.tenantId,
        userId: auth.userId,
        action: "team.position_changed",
        entityType: "team_member",
        entityId: body.user_id,
        changes: {
          position_id: { old: currentMember.id, new: body.position_id },
          role: { old: currentMember.role, new: patch.role },
        },
        requestId,
      }),
      emitEvent({
        tenantId: auth.tenantId,
        type: "team.position_changed",
        entityType: "team_member",
        entityId: body.user_id,
        payload: { position_id: body.position_id, role: patch.role },
        requestId,
      }),
    ]);
  }

  if (body.suspend !== undefined) {
    Promise.all([
      createAuditLog({
        tenantId: auth.tenantId,
        userId: auth.userId,
        action: body.suspend ? "team.member_suspended" : "team.member_unsuspended",
        entityType: "team_member",
        entityId: body.user_id,
        changes: { suspended_at: { old: currentMember.suspended_at, new: patch.suspended_at } },
        requestId,
      }),
      emitEvent({
        tenantId: auth.tenantId,
        type: body.suspend ? "team.member_suspended" : "team.member_unsuspended",
        entityType: "team_member",
        entityId: body.user_id,
        payload: { suspended: !!body.suspend },
        requestId,
      }),
    ]);
  }

  log.info({ userId: body.user_id }, "Team member updated");
  return apiSuccess(updated);
}
