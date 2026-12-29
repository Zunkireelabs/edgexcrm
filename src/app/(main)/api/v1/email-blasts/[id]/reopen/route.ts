import { NextRequest } from "next/server";
import { requireEmailCampaignsAccess } from "@/lib/email/outbound/api-guard";
import { apiSuccess, apiNotFound, apiConflict, apiServiceUnavailable } from "@/lib/api/response";
import { createRequestLogger } from "@/lib/logger";

interface RouteParams {
  params: Promise<{ id: string }>;
}

const REFUSED = "Only a campaign that was not sent to anyone can be edited again";

// POST /api/v1/email-blasts/[id]/reopen — a campaign that failed before any email existed goes back to draft.
// It never sends or schedules anything.
export async function POST(_request: NextRequest, { params }: RouteParams) {
  const log = createRequestLogger({ requestId: crypto.randomUUID(), method: "POST", path: "/api/v1/email-blasts/[id]/reopen" });

  const guard = await requireEmailCampaignsAccess();
  if (!guard.ok) return guard.response;
  const { db } = guard;
  const { id } = await params;

  const { data: existing, error: fetchError } = await db
    .from("email_blasts")
    .select("id, status, recipients_total")
    .eq("id", id)
    .is("deleted_at", null)
    .maybeSingle();
  if (fetchError) {
    log.error({ err: fetchError, blastId: id }, "Failed to read the email blast to reopen");
    return apiServiceUnavailable("Failed to reopen the campaign");
  }
  const blast = existing as unknown as { status: string; recipients_total: number } | null;
  if (!blast) return apiNotFound("Email campaign");
  if (blast.status !== "failed" || blast.recipients_total !== 0) return apiConflict(REFUSED);

  // Any email row means somebody may already have it, whatever the total says.
  const { count, error: countError } = await db
    .from("email_messages")
    .select("id", { count: "exact", head: true })
    .eq("source", "blast")
    .eq("source_id", id);
  if (countError || count === null) {
    log.error({ err: countError, blastId: id }, "Failed to check email blast messages before reopen");
    return apiServiceUnavailable("Failed to reopen the campaign");
  }
  if (count > 0) return apiConflict(REFUSED);

  const { data, error } = await db
    .from("email_blasts")
    .update({ status: "draft", scheduled_for: null, scheduled_by: null, failure_reason: null, started_at: null, completed_at: null })
    .eq("id", id)
    .eq("status", "failed")
    .eq("recipients_total", 0)
    .is("deleted_at", null)
    .select("*")
    .maybeSingle();
  if (error) {
    log.error({ err: error, blastId: id }, "Failed to reopen email blast");
    return apiServiceUnavailable("Failed to reopen the campaign");
  }
  if (!data) return apiConflict("This campaign has changed. Refresh and try again.");
  return apiSuccess(data);
}
