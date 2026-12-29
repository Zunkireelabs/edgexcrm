import { requireSmsAccess } from "@/lib/sms/api-guard";
import { loadTenantTimeZone } from "@/lib/email/outbound/tenant-time-zone";
import { apiSuccess, apiServiceUnavailable } from "@/lib/api/response";
import { loadBlastListSummary } from "@/lib/outbound/blast-list";
import { createRequestLogger } from "@/lib/logger";

// GET /api/v1/sms/blasts/summary — the numbers above the campaign list.
export async function GET() {
  const log = createRequestLogger({ requestId: crypto.randomUUID(), method: "GET", path: "/api/v1/sms/blasts/summary" });

  const guard = await requireSmsAccess();
  if (!guard.ok) return guard.response;
  const { auth, db } = guard;

  try {
    const zone = await loadTenantTimeZone(db, auth.tenantId);
    return apiSuccess(await loadBlastListSummary(db, "sms_blasts", zone));
  } catch (err) {
    log.error({ err }, "Failed to summarise sms blasts");
    return apiServiceUnavailable("Failed to load the campaign numbers");
  }
}
