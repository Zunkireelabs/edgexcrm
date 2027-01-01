import { NextRequest, after } from "next/server";
import { requireEmailCampaignsAccess } from "@/lib/email/outbound/api-guard";
import { apiSuccess, apiNotFound, apiConflict, apiServiceUnavailable, apiValidationError } from "@/lib/api/response";
import { blastNotReady } from "@/lib/email/outbound/blast-ready";
import { processOneBlast } from "@/lib/email/outbound/blast-runner";
import { findMissing, isSameSubjectBuilding, SAME_SUBJECT_BUILDING, loadRecipientLimit, loadSavedRows } from "@/lib/email/outbound/missing";
import { resolveAudience } from "@/lib/email/outbound/audience";
import { getDailyCapStatus } from "@/lib/email/outbound/cap";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { EMPTY_TREE, type FilterTree } from "@/lib/filters/types";
import type { TemplateWords } from "@/lib/email/template-words";
import { createRequestLogger } from "@/lib/logger";

// "Send to missing people" (EDGEX-330): the same campaign, to the people who match its filter and are not on its list.
// GET counts them. POST puts the campaign back to 'queued' and keeps completed_at, which tells the runner this is a
// second send; the runner then adds only the missing people.

interface RouteParams {
  params: Promise<{ id: string }>;
}

interface BlastRow {
  id: string;
  status: string;
  recipients_total: number;
  completed_at: string | null;
  subject_template: string;
  body_template: string;
  design: TemplateWords | null;
  audience_filter: FilterTree | null;
}

const NOBODY = "Everyone who matches is already on the list.";

/** The campaign and who is missing from it, or the response that says why not. */
async function load(id: string) {
  const guard = await requireEmailCampaignsAccess();
  if (!guard.ok) return { response: guard.response };
  const { auth, db } = guard;

  const { data, error } = await db
    .from("email_blasts")
    .select("id, status, recipients_total, completed_at, subject_template, body_template, design, audience_filter")
    .eq("id", id)
    .is("deleted_at", null)
    .maybeSingle();
  if (error) throw new Error(error.message);
  const blast = data as unknown as BlastRow | null;
  if (!blast) return { response: apiNotFound("Email campaign") };
  const finished = blast.status === "sent" || blast.status === "partially_failed" || (blast.status === "failed" && blast.recipients_total > 0);
  if (!finished) return { response: apiConflict("Only a finished campaign can be sent to missing people") };
  const notReady = blastNotReady(auth, blast);
  if (notReady) return { response: notReady };

  if (await isSameSubjectBuilding(auth.tenantId, blast)) return { response: apiConflict(SAME_SUBJECT_BUILDING) };

  const service = await createServiceClient();
  const result = await resolveAudience(auth, blast.audience_filter ?? EMPTY_TREE, { user: await createClient(), service, db });
  if (!result.ok) return { response: apiValidationError(result.errors) };
  const saved = await loadSavedRows(auth.tenantId, id);
  const found = await findMissing(auth.tenantId, blast, result.audience, saved, Date.now());
  // Leftover rows still queued count too, so the number shown equals the number sent.
  const missing = { ...found, willGet: found.sendable.length + found.leftovers.length };
  return { auth, db, blast, saved, missing, excluded: result.audience.excluded };
}

export async function GET(_request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const log = createRequestLogger({ requestId: crypto.randomUUID(), method: "GET", path: "/api/v1/email-blasts/[id]/send-missing" });
  try {
    const found = await load(id);
    if (found.response) return found.response;
    const { db, missing, excluded } = found;
    const cap = await getDailyCapStatus(db);
    return apiSuccess({
      willGet: missing.willGet,
      leftOut: {
        onList: missing.onList,
        sameSubject: missing.sameSubject,
        sameSubjectCampaigns: missing.sameSubjectCampaigns,
        noEmail: excluded.noEmail,
        malformed: excluded.malformed,
        suppressed: missing.suppressed.length + missing.unsubscribedLeftovers,
        maybeSent: missing.maybeSent,
        duplicateEmail: excluded.duplicateEmail,
      },
      cap: { dailyCap: cap.dailyCap, sentToday: cap.sentToday, remaining: cap.remaining },
    });
  } catch (err) {
    log.error({ err, blastId: id }, "Failed to count the people missing from a campaign");
    return apiServiceUnavailable("Couldn't count who is missing. Try again.");
  }
}

export async function POST(request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const log = createRequestLogger({ requestId: crypto.randomUUID(), method: "POST", path: "/api/v1/email-blasts/[id]/send-missing" });
  try {
    const { expected } = ((await request.json().catch(() => null)) ?? {}) as { expected?: unknown };
    const found = await load(id);
    if (found.response) return found.response;
    if (!Number.isInteger(expected)) return apiValidationError({ expected: ["expected is required"] });
    const { auth, db, blast, saved, missing } = found;

    if (missing.willGet === 0) return apiConflict(NOBODY);
    if (missing.willGet > (expected as number)) return apiConflict("The number changed. Check it and try again.");
    // The limit is for the whole campaign, checked before anything changes.
    const limit = await loadRecipientLimit(auth.tenantId);
    const people = saved.filter((r) => r.status !== "suppressed").length + missing.sendable.length;
    if (people > limit) return apiConflict(`That would make ${people} people, more than the limit of ${limit} per campaign.`);

    // Conditional on the status just read, so of two clicks only one wins.
    const { data: updated, error } = await db
      .from("email_blasts")
      .update({
        status: "queued",
        recipients_total: 0,
        started_at: new Date().toISOString(),
        completed_at: blast.completed_at ?? new Date().toISOString(),
        scheduled_for: null,
        scheduled_by: auth.userId,
        failure_reason: null,
      })
      .eq("id", id)
      .eq("status", blast.status)
      .select("*")
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (!updated) return apiConflict("This campaign has changed. Refresh and try again.");

    // As the Send route does: keeps running after the response; the timer is the safety net.
    after(() => {
      processOneBlast(auth.tenantId, id, auth.userId).catch((err) => log.error({ err, blastId: id }, "background send to missing people threw"));
    });
    return apiSuccess({ blast: updated });
  } catch (err) {
    log.error({ err, blastId: id }, "Failed to send a campaign to missing people");
    return apiServiceUnavailable("Couldn't send. Try again.");
  }
}
