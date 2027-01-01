import { NextRequest } from "next/server";
import { requireEmailCampaignsAccess } from "@/lib/email/outbound/api-guard";
import { apiSuccess, apiNotFound, apiConflict, apiServiceUnavailable } from "@/lib/api/response";
import { blastNotReady } from "@/lib/email/outbound/blast-ready";
import { loadTenantTimeZone } from "@/lib/email/outbound/tenant-time-zone";
import { parseScheduleTime } from "@/lib/outbound/schedule-time";
import type { TemplateWords } from "@/lib/email/template-words";
import { createRequestLogger } from "@/lib/logger";

interface RouteParams {
  params: Promise<{ id: string }>;
}

interface BlastRow {
  id: string;
  subject_template: string;
  body_template: string;
  status: string;
  design: TemplateWords | null;
}

// POST /api/v1/email-blasts/[id]/schedule { send_at_local } — schedule a draft, or move a scheduled campaign.
// The time is the company's wall-clock time.
export async function POST(request: NextRequest, { params }: RouteParams) {
  const log = createRequestLogger({ requestId: crypto.randomUUID(), method: "POST", path: "/api/v1/email-blasts/[id]/schedule" });

  const guard = await requireEmailCampaignsAccess();
  if (!guard.ok) return guard.response;
  const { auth, db } = guard;
  const { id } = await params;

  const body = (await request.json().catch(() => null)) as { send_at_local?: unknown } | null;

  const { data: blast, error: fetchError } = await db
    .from("email_blasts")
    .select("id, subject_template, body_template, status, design")
    .eq("id", id)
    .is("deleted_at", null)
    .maybeSingle();
  if (fetchError || !blast) return apiNotFound("Email campaign");
  const blastRow = blast as unknown as BlastRow;
  if (blastRow.status !== "draft" && blastRow.status !== "scheduled") {
    return apiConflict("This campaign has already started sending.");
  }
  const notReady = blastNotReady(auth, blastRow);
  if (notReady) return notReady;

  const timeZone = await loadTenantTimeZone(db, auth.tenantId);
  const parsed = parseScheduleTime(body?.send_at_local, timeZone);
  if (!parsed.ok) return parsed.response;
  const { sendAt } = parsed;

  // Conditional on the status: if the runner claimed it (or Send now did) since the read, nothing is written.
  const { data: updated, error } = await db
    .from("email_blasts")
    .update({ status: "scheduled", scheduled_for: sendAt.toISOString(), scheduled_by: auth.userId, failure_reason: null })
    .eq("id", id)
    .in("status", ["draft", "scheduled"])
    .select("*")
    .maybeSingle();
  if (error) {
    log.error({ err: error, blastId: id }, "Failed to schedule email blast");
    return apiServiceUnavailable("Failed to schedule the campaign");
  }
  if (!updated) return apiConflict("This campaign has already started sending.");

  log.info({ blastId: id, sendAt: sendAt.toISOString() }, "email blast scheduled");
  return apiSuccess(updated);
}

// DELETE /api/v1/email-blasts/[id]/schedule — back to draft.
export async function DELETE(_request: NextRequest, { params }: RouteParams) {
  const log = createRequestLogger({ requestId: crypto.randomUUID(), method: "DELETE", path: "/api/v1/email-blasts/[id]/schedule" });

  const guard = await requireEmailCampaignsAccess();
  if (!guard.ok) return guard.response;
  const { db } = guard;
  const { id } = await params;

  const { data: updated, error } = await db
    .from("email_blasts")
    .update({ status: "draft", scheduled_for: null, scheduled_by: null })
    .eq("id", id)
    .eq("status", "scheduled")
    .select("*")
    .maybeSingle();
  if (error) {
    log.error({ err: error, blastId: id }, "Failed to unschedule email blast");
    return apiServiceUnavailable("Failed to cancel the schedule");
  }
  if (!updated) return apiConflict("This campaign has already started sending.");
  return apiSuccess(updated);
}
