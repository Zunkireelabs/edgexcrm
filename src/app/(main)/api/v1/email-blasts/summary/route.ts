import { requireEmailCampaignsAccess } from "@/lib/email/outbound/api-guard";
import { loadTenantTimeZone } from "@/lib/email/outbound/tenant-time-zone";
import { apiSuccess, apiServiceUnavailable } from "@/lib/api/response";
import { loadBlastListSummary } from "@/lib/outbound/blast-list";
import { createRequestLogger } from "@/lib/logger";

const PROBLEM_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

// GET /api/v1/email-blasts/summary — the numbers above the campaign list.
export async function GET() {
  const log = createRequestLogger({ requestId: crypto.randomUUID(), method: "GET", path: "/api/v1/email-blasts/summary" });

  const guard = await requireEmailCampaignsAccess();
  if (!guard.ok) return guard.response;
  const { auth, db } = guard;

  try {
    const [summary, next, problem] = await Promise.all([
      loadTenantTimeZone(db, auth.tenantId).then((zone) => loadBlastListSummary(db, "email_blasts", zone)),
      db
        .from("email_blasts")
        .select("id, name, scheduled_for")
        .is("deleted_at", null)
        .eq("status", "scheduled")
        .order("scheduled_for", { ascending: true })
        .limit(1)
        .maybeSingle(),
      db
        .from("email_blasts")
        .select("id, name, failure_reason")
        .is("deleted_at", null)
        .eq("status", "failed")
        .eq("recipients_total", 0)
        .gte("completed_at", new Date(Date.now() - PROBLEM_WINDOW_MS).toISOString())
        .order("completed_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);
    if (next.error) throw new Error(next.error.message);
    if (problem.error) throw new Error(problem.error.message);
    return apiSuccess({ ...summary, next: next.data ?? null, problem: problem.data ?? null });
  } catch (err) {
    log.error({ err }, "Failed to summarise email blasts");
    return apiServiceUnavailable("Failed to load the campaign numbers");
  }
}
