import { NextRequest } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { authenticateRequest } from "@/lib/api/auth";
import { canViewLead, type ViewableLead } from "@/lib/ai/tools/universal/lib/lead-visibility";
import { scopedClient } from "@/lib/supabase/scoped";
import { getMentionableUserIds } from "@/lib/leads/mentionable-users";
import { apiSuccess, apiUnauthorized, apiNotFound, apiServiceUnavailable } from "@/lib/api/response";
import { createRequestLogger } from "@/lib/logger";

/**
 * GET /api/v1/leads/[id]/mentionable-users
 *
 * Returns the users that can be @mentioned in a note on this lead — the lead's
 * branch members plus its current assignee(s) and collaborators
 * (getMentionableUserIds; the same set the note's mention check accepts).
 * Excludes the caller themselves. Role-agnostic: any user who can access the
 * lead can fetch the list (unlike /api/v1/team which is admin-gated).
 */
export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const log = createRequestLogger({
    requestId: crypto.randomUUID(),
    method: "GET",
    path: `/api/v1/leads/${id}/mentionable-users`,
  });

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();

  const supabase = await createServiceClient();

  // Verify lead exists, not soft-deleted, tenant scoped.
  const { data: lead } = await supabase
    .from("leads")
    .select("id, assigned_to, branch_id, pipeline_id, list_id")
    .eq("id", id)
    .eq("tenant_id", auth.tenantId)
    .is("deleted_at", null)
    .single();

  if (!lead) return apiNotFound("Lead");

  // Same rule as the lead page itself (GET /api/v1/leads/[id]) — collaborators included.
  const db = await scopedClient(auth);
  if (!(await canViewLead(db, auth, lead as ViewableLead))) return apiNotFound("Lead");

  let memberIds: string[];
  try {
    memberIds = await getMentionableUserIds(db, lead as ViewableLead);
  } catch (err) {
    log.error({ err }, "Failed to fetch mentionable users");
    return apiServiceUnavailable("Failed to load people to mention");
  }

  // Enrich with names/emails from auth.users (service-only admin API).
  const { data: authData } = await supabase.auth.admin.listUsers({ perPage: 1000 });
  const userMap = new Map<string, string>();
  const nameMap = new Map<string, string | null>();
  for (const u of authData?.users || []) {
    userMap.set(u.id, u.email || "");
    const meta = u.user_metadata as Record<string, unknown> | undefined;
    nameMap.set(u.id, (meta?.name ?? meta?.full_name ?? null) as string | null);
  }

  const users = memberIds
    .filter((uid) => uid !== auth.userId)
    .map((uid) => ({
      user_id: uid,
      name: nameMap.get(uid) ?? null,
      email: userMap.get(uid) || "",
    }))
    // Only users we can label (a name or an email) are useful to mention.
    .filter((u) => u.name || u.email);

  return apiSuccess(users);
}
