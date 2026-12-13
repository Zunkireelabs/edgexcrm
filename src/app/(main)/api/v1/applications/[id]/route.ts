import { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/api/auth";
import { getApplicationWithAccess, canManageApplicationForLead } from "@/lib/api/applications";
import {
  apiSuccess,
  apiUnauthorized,
  apiForbidden,
  apiNotFound,
  apiError,
  apiValidationError,
} from "@/lib/api/response";
import { createRequestLogger } from "@/lib/logger";
import { scopedClient } from "@/lib/supabase/scoped";
import { createServiceClient } from "@/lib/supabase/server";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { createAuditLog, emitEvent } from "@/lib/api/audit";
import { canonicalizeDestinationsForTenant } from "@/lib/leads/destination-catalog";
import { normalizeFieldOfStudy, normalizeDegreeLevel } from "@/lib/leads/destination-normalize";
import { appliedDateForStage, type AppliedStageLike } from "@/industries/education-consultancy/features/application-tracking/lib/applied-date";
import { tenantToday } from "@/lib/applications/applied-date";
import { offerTypeForStageMove, type OfferStageLike } from "@/industries/education-consultancy/features/application-tracking/lib/offer-tag";
import { missingMessage } from "@/industries/education-consultancy/features/application-tracking/lib/stage-requirements";
import { mergedRequirementValues, missingForStageMove } from "@/lib/applications/stage-gate";
import { ownerBypassesApplicationGates, recordOwnerGateBypass } from "@/lib/leads/applications-readiness";

interface Props {
  params: Promise<{ id: string }>;
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function GET(_request: NextRequest, { params }: Props) {
  const { id } = await params;
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!getFeatureAccess(auth.industryId, FEATURES.APPLICATION_TRACKING)) return apiForbidden();

  const { allowed, application, dbError } = await getApplicationWithAccess<
    Record<string, unknown> & { lead_id: string }
  >(
    auth,
    id,
    "*, leads!applications_lead_id_fkey(id,first_name,last_name,email), application_stages!applications_stage_id_fkey(id,name,slug,color,position,terminal_type)"
  );
  if (dbError) return apiError("DB_ERROR", "Failed to fetch application", 500);
  if (!application || !allowed) return apiNotFound("Application");
  return apiSuccess(application);
}

export async function PATCH(request: NextRequest, { params }: Props) {
  const { id } = await params;
  const requestId = crypto.randomUUID();
  const log = createRequestLogger({ requestId, method: "PATCH", path: `/api/v1/applications/${id}` });

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!getFeatureAccess(auth.industryId, FEATURES.APPLICATION_TRACKING)) return apiForbidden();

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return apiError("INVALID_JSON", "Request body must be valid JSON", 400);
  }

  // Fix 4: preserve POST invariants — reject empty/null for required fields
  if (body.university_name !== undefined) {
    const trimmed = String(body.university_name ?? "").trim();
    if (!trimmed) return apiValidationError({ university_name: ["university_name is required"] });
    body.university_name = trimmed;
  }
  if (body.program_name !== undefined) {
    const trimmed = String(body.program_name ?? "").trim();
    if (!trimmed) return apiValidationError({ program_name: ["program_name is required"] });
    body.program_name = trimmed;
  }

  const { allowed, application: existing, parentLead, dbError } = await getApplicationWithAccess<
    Record<string, unknown> & { lead_id: string; stage_id: string; assigned_to: string | null }
  >(auth, id, "*");
  if (dbError) return apiError("DB_ERROR", "Failed to fetch application", 500);
  if (!existing || !allowed || !parentLead) return apiNotFound("Application");
  if (!canManageApplicationForLead(auth, parentLead)) return apiForbidden();
  const existingRow = existing;

  const db = await scopedClient(auth);
  const patch: Record<string, unknown> = {};
  // EDGEX-230: true when THIS route set offer_type because of the stage move (the client did not send one).
  let offerTypeFollowedStage = false;
  // EDGEX-233: true when THIS route filled in applied_date because the application reached the submit stage.
  let appliedDateFollowedStage = false;
  // EDGEX-270: what an owner moved past (they skip the "still needed" checks, as EDGEX-183); noted on the lead after the move.
  let ownerSkipped: string[] = [];

  // Stage change: sync status slug from the new stage
  if (body.stage_id !== undefined && body.stage_id !== existingRow.stage_id) {
    const { data: stage } = await db
      .from("application_stages")
      .select("id, slug, name, position, is_terminal, terminal_type, pipeline_id, is_submit_stage")
      .eq("id", String(body.stage_id))
      .maybeSingle();
    const stageRow = stage as
      | { id: string; slug: string; name?: string; position?: number; is_terminal?: boolean; terminal_type: string | null; pipeline_id: string | null; is_submit_stage?: boolean | null }
      | null;
    if (!stageRow) return apiError("NOT_FOUND", "Application stage not found", 404);
    // EDGEX-270: a forward move needs what the stages up to the target ask for (back and ended moves never do). Checked on the
    // stored row merged with this same request's changes, before anything is written.
    const missing = await missingForStageMove(db, mergedRequirementValues(existingRow, body), existingRow.stage_id, stageRow);
    if (missing.length > 0) {
      if (!ownerBypassesApplicationGates(auth)) {
        return apiError("STAGE_REQUIREMENTS", missingMessage(stageRow.name ?? "this stage", missing), 422, { missing: missing.map((m) => ({ field: m.field, label: m.label })) });
      }
      ownerSkipped = missing.map((m) => m.label);
    }
    patch.stage_id = body.stage_id;
    patch.status = stageRow.slug;
    // Stage-age badge tracks stage moves only, not every field edit — set it here
    // (not via the updated_at trigger) so notes/deadline/etc. edits don't reset it.
    patch.stage_changed_at = new Date().toISOString();
    // The application's pipeline follows its stage: a move into a stage of another pipeline must not
    // leave the application counted in its old pipeline. A stage with no pipeline recorded (legacy
    // rows) never wipes the application's own pipeline_id.
    if (stageRow.pipeline_id && stageRow.pipeline_id !== existingRow.pipeline_id) {
      patch.pipeline_id = stageRow.pipeline_id;
    }
    // The pipeline's stages are read once for both rules below (offer_type follows the stage; applied_date is
    // set on reaching the submit stage). Each rule only runs when the request doesn't send that field itself.
    const wantsOffer = body.offer_type === undefined;
    const wantsApplied = body.applied_date === undefined && !existingRow.applied_date;
    if ((wantsOffer || wantsApplied) && stageRow.pipeline_id && typeof stageRow.position === "number") {
      const { data: peers } = await db
        .from("application_stages")
        .select("id, slug, name, position, is_terminal, terminal_type, pipeline_id, is_submit_stage")
        .eq("pipeline_id", stageRow.pipeline_id);
      const peerRows = (peers ?? []) as unknown as (OfferStageLike & AppliedStageLike)[];
      // EDGEX-230: offer_type follows the stage (kept in step for the AI tools; not shown in the UI). Offer stage -> that
      // kind; a stage before the offers -> cleared; later / finished stages / pipelines without offer stages -> unchanged.
      if (wantsOffer) {
        const next = offerTypeForStageMove(
          { slug: stageRow.slug, name: stageRow.name ?? "", position: stageRow.position, is_terminal: stageRow.is_terminal, terminal_type: stageRow.terminal_type, pipeline_id: stageRow.pipeline_id },
          peerRows,
        );
        if (next !== undefined && next !== (existingRow.offer_type ?? null)) {
          patch.offer_type = next;
          offerTypeFollowedStage = true;
        }
      }
      // EDGEX-233: the Applied date is automatic: the first time the application reaches the submit stage.
      if (wantsApplied) {
        const applied = appliedDateForStage(
          { slug: stageRow.slug, name: stageRow.name ?? "", position: stageRow.position, is_terminal: stageRow.is_terminal, terminal_type: stageRow.terminal_type, is_submit_stage: stageRow.is_submit_stage },
          peerRows,
          null,
          await tenantToday(auth.tenantId),
        );
        if (applied) {
          patch.applied_date = applied;
          appliedDateFollowedStage = true;
        }
      }
    }
  }

  // Scalar fields
  const updatable = [
    "university_name",
    "program_name",
    "intake_term",
    "offer_type",
    "application_deadline",
    "application_fee_paid",
    "tuition_fee",
    "deposit_paid",
    "offer_letter_url",
    "notes",
    "agent_id",
    "applied_date",
    "intake_start_date",
    "degree_level",
    "field_of_study",
  ];
  for (const field of updatable) {
    if (body[field] !== undefined) patch[field] = body[field] ?? null;
  }
  // Same normalization as leads.destinations/field_of_study/degree_level — strip
  // decoration, dedupe destinations, never rewrite to a spelling that doesn't match
  // the tenant's own catalog.
  if (patch.degree_level !== undefined) {
    patch.degree_level = normalizeDegreeLevel(patch.degree_level as string | null);
  }
  if (patch.field_of_study !== undefined) {
    patch.field_of_study = normalizeFieldOfStudy(patch.field_of_study as string | null);
  }
  // The APPLICATION's own counsellor (EDGEX-141 Phase 4, bulk "Assign counsellor"). A uuid of a
  // member of THIS workspace, or null to clear it (the board then falls back to the lead's
  // counsellor). Deliberately no notification/email here: this is a field edit, recorded by the
  // generic application.updated audit row below like every other field.
  if (body.assigned_to !== undefined) {
    const raw = body.assigned_to;
    if (raw !== null && (typeof raw !== "string" || !UUID_SHAPE.test(raw))) {
      return apiValidationError({ assigned_to: ["Must be a user id or null"] });
    }
    if (raw !== null) {
      const { data: member, error: memberError } = await db
        .from("tenant_users")
        .select("user_id")
        .eq("user_id", raw)
        .maybeSingle();
      if (memberError) {
        log.error({ error: memberError }, "Failed to check assignee membership");
        return apiError("DB_ERROR", "Failed to update application", 500);
      }
      if (!member) return apiValidationError({ assigned_to: ["Not a member of this workspace"] });
    }
    patch.assigned_to = raw;
  }

  if (body.countries !== undefined) {
    if (!Array.isArray(body.countries) || !body.countries.every((c) => typeof c === "string")) {
      return apiValidationError({ countries: ["Must be an array of strings"] });
    }
    patch.countries = await canonicalizeDestinationsForTenant(await createServiceClient(), auth.tenantId, body.countries);
  }

  // Stamp note authorship whenever the notes text actually changes (migration
  // 219) — this is what the lead Activity timeline's "Application note" row
  // resolves its "· <actor>" from. A no-op notes patch (same string) is left
  // alone so it doesn't reattribute an unrelated field edit.
  if ("notes" in patch && patch.notes !== existingRow.notes) {
    patch.notes_updated_by = auth.userId;
    patch.notes_updated_at = new Date().toISOString();
  }

  if (Object.keys(patch).length === 0) return apiSuccess(existingRow);

  const { data: updated, error } = await db
    .from("applications")
    .update(patch)
    .eq("id", id)
    .select("*, leads!applications_lead_id_fkey(id,first_name,last_name,email), application_stages!applications_stage_id_fkey(id,name,slug,color,position,terminal_type)")
    .single();

  if (error) {
    log.error({ error }, "Failed to update application");
    return apiError("DB_ERROR", "Failed to update application", 500);
  }

  await recordOwnerGateBypass(auth, existingRow.lead_id, ownerSkipped, requestId, "moved forward");

  // Stage-move bookkeeping fields (stage_id + the status/stage_changed_at this
  // route derives from it above, incl. pipeline_id when the move crosses pipelines) get their own dedicated "application.
  // stage_changed" audit-log row below — they must NOT also count toward the
  // generic "application.updated" one, or a plain drag-a-card action (which
  // touches exactly these 3 fields and nothing else) writes TWO audit_logs
  // rows for one action: "Updated 3 fields" right next to "Stage changed to
  // X" in the Activity tab. isStageMove is true for that common case — the
  // generic audit-log write is skipped entirely then. A request that
  // changes stage_id ALONGSIDE an unrelated field (e.g. notes) in the same
  // PATCH still gets both rows, but the generic one's `patch` only reflects
  // the genuinely-separate field(s), so its own "Updated N fields" count
  // isn't inflated by bookkeeping it doesn't actually describe.
  // EDGEX-230: an offer_type the route itself set because of the move is part of the move: it is logged on the
  // stage_changed row (old/new are both in changes.patch, the Activity tab prints "Offer type set to ...") and
  // does not get a separate "Updated offer type" row. An offer_type the user sent explicitly is a normal edit.
  const STAGE_BOOKKEEPING_FIELDS = new Set(["stage_id", "status", "stage_changed_at", "pipeline_id", ...(offerTypeFollowedStage ? ["offer_type"] : []), ...(appliedDateFollowedStage ? ["applied_date"] : [])]);
  const isStageMove = patch.stage_id !== undefined;
  const nonStageFields = Object.fromEntries(Object.entries(patch).filter(([k]) => !STAGE_BOOKKEEPING_FIELDS.has(k)));
  const nonStageFieldKeys = Object.keys(nonStageFields);

  const events: Promise<unknown>[] = [
    emitEvent({
      tenantId: auth.tenantId,
      type: "application.updated",
      entityType: "application",
      entityId: id,
      requestId,
      payload: { changed_fields: Object.keys(patch), old: existingRow, new: patch },
    }),
  ];

  if (!isStageMove || nonStageFieldKeys.length > 0) {
    events.push(
      createAuditLog({
        tenantId: auth.tenantId,
        userId: auth.userId,
        action: "application.updated",
        entityType: "application",
        entityId: id,
        changes: isStageMove
          ? { patch: { old: existingRow, new: nonStageFields } }
          : { patch: { old: existingRow, new: patch } },
        requestId,
      })
    );
  }

  if (isStageMove) {
    events.push(
      // Distinct audit_logs row (not just the generic application.updated one
      // above) so the Activity tab's dedicated stage_changed rendering — which
      // reads changes.patch.new.status — actually fires. Previously this only
      // emitted an event and never wrote to audit_logs, so stage moves silently
      // never appeared in the application's own Activity tab.
      createAuditLog({
        tenantId: auth.tenantId,
        userId: auth.userId,
        action: "application.stage_changed",
        entityType: "application",
        entityId: id,
        changes: {
          patch: { old: existingRow, new: patch },
          // EDGEX-230: tells the Activity tab the offer type changed BECAUSE of this move (see getDescription).
          // EDGEX-233: same idea for the automatic Applied date ("· Applied date set to Dec 9").
          ...(appliedDateFollowedStage ? { applied_follow: { old: existingRow.applied_date ?? null, new: patch.applied_date ?? null } } : {}),
          ...(offerTypeFollowedStage ? { offer_follow: { old: existingRow.offer_type ?? null, new: patch.offer_type ?? null } } : {}),
        },
        requestId,
      }),
      emitEvent({
        tenantId: auth.tenantId,
        type: "application.stage_changed",
        entityType: "application",
        entityId: id,
        requestId,
        payload: { old_stage_id: existingRow.stage_id, new_stage_id: patch.stage_id },
      })
    );
  }

  await Promise.all(events);
  log.info({ applicationId: id }, "Application updated");
  return apiSuccess(updated);
}

export async function DELETE(_request: NextRequest, { params }: Props) {
  const { id } = await params;
  const requestId = crypto.randomUUID();
  const log = createRequestLogger({ requestId, method: "DELETE", path: `/api/v1/applications/${id}` });

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!getFeatureAccess(auth.industryId, FEATURES.APPLICATION_TRACKING)) return apiForbidden();

  const { allowed, application: existing, parentLead, dbError } = await getApplicationWithAccess<{
    id: string;
    lead_id: string;
    assigned_to: string | null;
  }>(auth, id, "id, lead_id, assigned_to");
  if (dbError) return apiError("DB_ERROR", "Failed to fetch application", 500);
  if (!existing || !allowed || !parentLead) return apiNotFound("Application");
  if (!canManageApplicationForLead(auth, parentLead)) return apiForbidden();

  const db = await scopedClient(auth);
  const { error } = await db
    .from("applications")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", id);

  if (error) {
    log.error({ error }, "Failed to delete application");
    return apiError("DB_ERROR", "Failed to delete application", 500);
  }

  await Promise.all([
    createAuditLog({
      tenantId: auth.tenantId,
      userId: auth.userId,
      action: "application.deleted",
      entityType: "application",
      entityId: id,
      requestId,
    }),
    emitEvent({
      tenantId: auth.tenantId,
      type: "application.deleted",
      entityType: "application",
      entityId: id,
      requestId,
    }),
  ]);

  log.info({ applicationId: id }, "Application soft-deleted");
  return apiSuccess({ id });
}
