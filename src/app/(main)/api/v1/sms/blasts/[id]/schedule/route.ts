import { NextRequest } from "next/server";
import { requireSmsAccess } from "@/lib/sms/api-guard";
import { apiSuccess, apiConflict, apiServiceUnavailable } from "@/lib/api/response";
import { loadTenantSmsSettings, resolveTenantTimezone } from "@/lib/sms/settings";
import { parseScheduleTime } from "@/lib/outbound/schedule-time";
import { createRequestLogger } from "@/lib/logger";

// POST /api/v1/sms/blasts/[id]/schedule { send_at_local } — moves a SCHEDULED campaign to another time (company wall
// clock). Same people, same held credits. Drafts are scheduled by /send.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const log = createRequestLogger({ requestId: crypto.randomUUID(), method: "POST", path: "/api/v1/sms/blasts/[id]/schedule" });

  const guard = await requireSmsAccess();
  if (!guard.ok) return guard.response;
  const { auth, db } = guard;
  const { id } = await params;

  const body = (await request.json().catch(() => null)) as { send_at_local?: unknown } | null;
  const timeZone = await resolveTenantTimezone(db, auth.tenantId, (await loadTenantSmsSettings(db)).timezone);
  const parsed = parseScheduleTime(body?.send_at_local, timeZone);
  if (!parsed.ok) return parsed.response;

  // Conditional: once the job has claimed it, or it was cancelled, nothing is written.
  const { data, error } = await db
    .from("sms_blasts")
    .update({ scheduled_for: parsed.sendAt.toISOString() })
    .eq("id", id)
    .eq("status", "scheduled")
    .is("deleted_at", null)
    .select("*")
    .maybeSingle();
  if (error) {
    log.error({ err: error, blastId: id }, "Failed to change the SMS schedule");
    return apiServiceUnavailable("Failed to change the time");
  }
  if (!data) return apiConflict("This campaign is no longer scheduled.");
  return apiSuccess(data);
}
