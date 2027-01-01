import { createServerClient } from "@supabase/ssr";
import { createServiceClient } from "@/lib/supabase/server";
import type { UserRole } from "@/types/database";
import { resolvePermissions, isInboxBlockedByBranch, type BranchInboxRow, normalizeRole, type ResolvedPermissions, type PositionPermissions } from "@/lib/api/permissions";
import { resolveEntitlements, type Entitlements } from "@/lib/api/entitlements";
import { cookies } from "next/headers";
import type { LeadMembership } from "@/lib/leads/branch-membership";
import { isOwnerOrAdmin } from "@/lib/roles";
import { branchMemberIds as fetchBranchMemberIds } from "@/lib/leads/branch-membership";

export interface AuthContext {
  userId: string;
  email: string;
  tenantId: string;
  role: UserRole;
  industryId: string | null;
  positionId: string | null;
  positionSlug: string | null;
  branchId: string | null;
  branchMemberIds: string[];
  permissions: ResolvedPermissions;
  plan: string;
  entitlements: Entitlements;
}

/**
 * Resolves a tenant_users membership row into a full AuthContext — the
 * userId -> AuthContext half of authenticateRequest(), extracted so a caller
 * with no session (Phase 5.4c-2a's approval executor: a real human approved
 * the write, but there's no request/cookie context to authenticate) can
 * build the exact same AuthContext an interactive request would get for that
 * user, and execute with exactly their permissions.
 *
 * `tenantId` is optional so authenticateRequest() below can stay a thin,
 * behavior-identical wrapper: omitted, this queries by user_id alone (a
 * single-tenant-per-login assumption — `.single()` fails closed if that ever
 * stops holding). The approval executor always passes tenantId explicitly
 * (the agent run knows which tenant it's in; a user can belong to several).
 *
 * `email` is optional for the same reason: authenticateRequest() already has
 * it from the session and passes it straight through; a session-less caller
 * omits it and this falls back to `auth.admin.getUserById` (no auth.users
 * row is available any other way outside a session).
 */
export async function buildUserAuthContext(
  userId: string,
  tenantId?: string,
  email?: string,
): Promise<AuthContext | null> {
  // EDGEX-248: every request used to pay a DB trip here. The lookup is kept per process for AUTH_CACHE_TTL_MS;
  // in-app writes that change it call invalidateAuthCache(). Keyed on email too so a caller never gets another's email.
  // EDGEX-254: the entry holds the PROMISE and is set when the lookup STARTS, so callers that arrive while it runs
  // (a page fires ~19 API calls at once) wait for that one lookup instead of each paying their own DB trip.
  const key = `${userId}|${tenantId ?? ""}|${email ?? ""}`;
  const copy = (ctx: AuthContext | null) => (ctx ? { ...ctx } : null); // per-caller copy
  const hit = authCache.get(key);
  if (hit && hit.expires > Date.now()) return copy(await hit.promise);
  authCache.delete(key);

  const entry = { promise: loadUserAuthContext(userId, tenantId, email), expires: Date.now() + AUTH_CACHE_TTL_MS };
  if (authCache.size >= AUTH_CACHE_MAX) authCache.delete(authCache.keys().next().value as string); // oldest first
  authCache.set(key, entry);
  // Never keep "no membership" / suspended (null) or a failure; only drop OUR entry, never a newer one for the same key.
  const forget = () => { if (authCache.get(key) === entry) authCache.delete(key); };
  entry.promise.then((ctx) => { if (!ctx) forget(); }, forget);
  return copy(await entry.promise); // a rejection still reaches every waiting caller
}

const AUTH_CACHE_TTL_MS = 30_000;
const AUTH_CACHE_MAX = 1000;
const authCache = new Map<string, { promise: Promise<AuthContext | null>; expires: number }>();

/**
 * Drop cached auth contexts after an in-app write that changes what loadUserAuthContext reads (role, position,
 * branch, suspension, position permissions, branch membership). No arg = clear all — use it when the change can
 * affect other users too (position permissions, branch moves change other managers' branchMemberIds).
 * Per process only: a change made outside the app is picked up within AUTH_CACHE_TTL_MS. In-flight lookups are
 * dropped too, and since entries are only set when a lookup starts, one that resolves after this is NOT put back.
 */
export function invalidateAuthCache(userId?: string): void {
  if (userId === undefined) return authCache.clear();
  for (const key of authCache.keys()) if (key.startsWith(`${userId}|`)) authCache.delete(key);
}

/**
 * For unattended work: always reads fresh (no cache) and throws when the membership cannot be READ, so a database
 * error is never taken for "this person no longer has access".
 */
export function buildUserAuthContextStrict(userId: string, tenantId: string): Promise<AuthContext | null> {
  return loadUserAuthContext(userId, tenantId, undefined, true);
}

async function loadUserAuthContext(
  userId: string,
  tenantId?: string,
  email?: string,
  throwOnReadError = false,
): Promise<AuthContext | null> {
  // Use service client to bypass RLS for tenant lookup
  const serviceClient = await createServiceClient();
  let membershipQuery = serviceClient
    .from("tenant_users")
    .select(
      "tenant_id, role, position_id, branch_id, suspended_at, tenants(industry_id, plan, entitlement_overrides, branches!branches_tenant_id_fkey(id, inbox_enabled)), positions(permissions, slug)"
    )
    .eq("user_id", userId);
  if (tenantId) membershipQuery = membershipQuery.eq("tenant_id", tenantId);

  const { data: membership, error: membershipError } = await membershipQuery.single<{
    tenant_id: string;
    role: string;
    position_id: string | null;
    branch_id: string | null;
    suspended_at: string | null;
    tenants:
      | { industry_id: string | null; plan: string; entitlement_overrides: Record<string, unknown> }
      | { industry_id: string | null; plan: string; entitlement_overrides: Record<string, unknown> }[]
      | null;
    positions:
      | { permissions: PositionPermissions; slug: string }
      | { permissions: PositionPermissions; slug: string }[]
      | null;
  }>();

  // PGRST116 = no such row, which is an answer, not a failed read.
  if (membershipError && throwOnReadError && membershipError.code !== "PGRST116") {
    throw new Error(`could not read the membership: ${membershipError.message}`);
  }
  if (!membership) return null;
  // A suspended member (migration 220) is treated identically to "no
  // membership" — every existing caller already handles a null AuthContext
  // (API routes 401, dashboard pages redirect to /login), so this needs no
  // new response shape anywhere. Their tenant_users row is deliberately NOT
  // deleted, so name resolution (assignee/activity-author lookups elsewhere
  // in the app) keeps working — only login/API access is blocked here.
  if (membership.suspended_at) return null;

  const tenantsEmbed = Array.isArray(membership.tenants)
    ? membership.tenants[0] ?? null
    : membership.tenants;

  const positionEmbed = Array.isArray(membership.positions)
    ? membership.positions[0] ?? null
    : membership.positions;
  const positionPermissions = (positionEmbed?.permissions ?? null) as PositionPermissions | null;
  const positionSlug = positionEmbed?.slug ?? null;
  const normalizedRole = normalizeRole(membership.role);
  const resolvedBranchId = membership.branch_id ?? null;
  const permissions = resolvePermissions(
    normalizedRole,
    positionPermissions,
    isInboxBlockedByBranch(resolvedBranchId, (tenantsEmbed as { branches?: BranchInboxRow[] } | null)?.branches),
  );

  const memberIds =
    (permissions.leadScope === "team" || positionSlug === "lead-executive") && resolvedBranchId
      ? await fetchBranchMemberIds(serviceClient, membership.tenant_id, resolvedBranchId)
      : [];

  let resolvedEmail = email;
  if (resolvedEmail === undefined) {
    const { data: userData } = await serviceClient.auth.admin.getUserById(userId);
    resolvedEmail = userData?.user?.email || "";
  }

  return {
    userId,
    email: resolvedEmail,
    tenantId: membership.tenant_id,
    role: normalizedRole,
    industryId: tenantsEmbed?.industry_id ?? null,
    positionId: membership.position_id ?? null,
    positionSlug,
    branchId: resolvedBranchId,
    branchMemberIds: memberIds,
    permissions,
    plan: tenantsEmbed?.plan ?? "starter",
    entitlements: resolveEntitlements({
      plan: tenantsEmbed?.plan,
      entitlement_overrides: tenantsEmbed?.entitlement_overrides,
    }),
  };
}

export async function authenticateRequest(): Promise<AuthContext | null> {
  try {
    const cookieStore = await cookies();

    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() {
            return cookieStore.getAll();
          },
          setAll(cookiesToSet) {
            try {
              cookiesToSet.forEach(({ name, value, options }) =>
                cookieStore.set(name, value, options)
              );
            } catch {
              // Called from a read-only context (e.g. Server Component); safe to ignore —
              // this Route Handler's own getClaims()/getUser() call below already
              // refreshes/rotates the session cookie when the token is stale (middleware
              // skips /api/* since #335, so this is the only place it happens for API routes).
            }
          },
        },
      }
    );

    // getClaims() verifies the JWT locally instead of getUser()'s network round-trip —
    // see docs/PERF-ROUNDTRIP-BRIEF.md. Falls back to a network call itself only for
    // HS256-signed tokens, no kid, or no WebCrypto.
    const { data, error } = await supabase.auth.getClaims();

    if (error || !data) return null;

    return await buildUserAuthContext(data.claims.sub, undefined, data.claims.email || "");
  } catch (e) {
    console.error("[authenticateRequest] unexpected error", e);
    return null;
  }
}

export function requireAdmin(auth: AuthContext): boolean {
  return isOwnerOrAdmin(auth.role);
}

/**
 * Is the caller a CURRENT assignee of this lead (branch roster row or the lead's
 * own assigned_to)? The one named rule for "assignee only" writes — reads use
 * canViewLead (src/lib/ai/tools/universal/lib/lead-visibility.ts) instead.
 */
export function isLeadAssignee(
  auth: Pick<AuthContext, "userId">,
  lead: { assigned_to: string | null },
  membership: LeadMembership,
): boolean {
  return membership.some((m) => m.assigned_to === auth.userId) || lead.assigned_to === auth.userId;
}

export function requireLeadBranchAccess(
  auth: Pick<AuthContext, "userId" | "branchId" | "branchMemberIds"> & {
    permissions: Pick<ResolvedPermissions, "leadScope">;
  },
  lead: { assigned_to: string | null; branch_id?: string | null },
  membership: LeadMembership,
): boolean {
  if (auth.permissions.leadScope !== "team") return true;
  if (!auth.branchId) return isLeadAssignee(auth, lead, membership); // §4.1
  // A team manager may read any lead in their branch — via the lead_branches
  // roster, a direct branch_id, or an assignee who is a branch member. Mirrors
  // requireLeadAccess + the getLeads list scope so detail/sub-resource reads
  // match exactly what the manager already sees in their list (no list-shows /
  // detail-404 split).
  return (
    membership.some((m) => m.branch_id === auth.branchId) ||
    lead.branch_id === auth.branchId ||
    (lead.assigned_to !== null && auth.branchMemberIds.includes(lead.assigned_to))
  );
}

// Walk-in "other" contacts (the education Contacts page) are branch-shared: any
// user in the contact's branch may read/append its notes & check-ins, even an
// own-scope holder who isn't the assignee. Narrowed to the "other" tag so
// regular pipeline leads are unaffected. Mirrors the Contacts page's own
// branch-scoping (admin/owner see all branches; branch users see their branch).
export function isOwnBranchContact(
  auth: AuthContext,
  lead: { branch_id?: string | null; tags?: string[] | null },
): boolean {
  return (
    auth.branchId != null &&
    lead.branch_id === auth.branchId &&
    Array.isArray(lead.tags) &&
    lead.tags.includes("other")
  );
}

export interface UserContext {
  userId: string;
  email: string;
}

export async function authenticateUser(): Promise<UserContext | null> {
  try {
    const cookieStore = await cookies();

    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL!,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
      {
        cookies: {
          getAll() {
            return cookieStore.getAll();
          },
          setAll(cookiesToSet) {
            try {
              cookiesToSet.forEach(({ name, value, options }) =>
                cookieStore.set(name, value, options)
              );
            } catch {
              // Called from a read-only context; safe to ignore.
            }
          },
        },
      }
    );

    const {
      data: { user },
    } = await supabase.auth.getUser();

    if (!user) return null;

    return {
      userId: user.id,
      email: user.email || "",
    };
  } catch (e) {
    console.error("[authenticateUser] unexpected error", e);
    return null;
  }
}

export function requireLeadAccess(
  auth: AuthContext,
  lead: { assigned_to: string | null; branch_id?: string | null },
  membership: LeadMembership,
): boolean {
  const p = auth.permissions;
  if (p.baseTier === "owner" || p.baseTier === "admin") return true;
  if (!p.canEditLeads) return false;
  const isAssignee = isLeadAssignee(auth, lead, membership);
  if (p.leadScope === "own") return isAssignee;
  if (p.leadScope === "team") {
    if (!auth.branchId) return isAssignee; // §4.1 NULL-branch fallback
    // Mirror getLeads branch scope: lead is editable if it's in the manager's branch
    // (via lead_branches roster or direct branch_id), not just if assigned to a branch member.
    return (
      membership.some((m) => m.branch_id === auth.branchId) ||
      lead.branch_id === auth.branchId ||
      (lead.assigned_to !== null && auth.branchMemberIds.includes(lead.assigned_to))
    );
  }
  return true;
}

export function isCounselorOrAbove(auth: AuthContext): boolean {
  return auth.role === "owner" || auth.role === "admin" || auth.role === "staff";
}

export async function resolvePositionSlug(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  tenantId: string,
  userId: string
): Promise<string | null> {
  const { data } = await supabase
    .from("tenant_users")
    .select("positions(slug)")
    .eq("user_id", userId)
    .eq("tenant_id", tenantId)
    .maybeSingle<{ positions: { slug: string } | { slug: string }[] | null }>();

  if (!data) return null;
  const positionEmbed = Array.isArray(data.positions) ? data.positions[0] ?? null : data.positions;
  return positionEmbed?.slug ?? null;
}

export function getClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    return forwarded.split(",")[0].trim();
  }
  return request.headers.get("x-real-ip") || "unknown";
}
