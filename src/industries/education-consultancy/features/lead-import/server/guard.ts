// The one gate every /api/v1/lead-imports route runs through: signed in, education tenant, owner or admin.
import { authenticateRequest, requireAdmin, type AuthContext } from "@/lib/api/auth";
import { apiForbidden, apiUnauthorized } from "@/lib/api/response";
import { scopedClient, type ScopedClient } from "@/lib/supabase/scoped";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";

export async function requireImportAccess(): Promise<{ ok: true; auth: AuthContext; db: ScopedClient } | { ok: false; response: Response }> {
  const auth = await authenticateRequest();
  if (!auth) return { ok: false, response: apiUnauthorized() };
  if (!getFeatureAccess(auth.industryId, FEATURES.LEAD_IMPORT)) return { ok: false, response: apiForbidden() };
  if (!requireAdmin(auth)) return { ok: false, response: apiForbidden("Only an owner or admin can import") };
  return { ok: true, auth, db: await scopedClient(auth) };
}
