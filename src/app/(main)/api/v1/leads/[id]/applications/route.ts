import { NextRequest } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { authenticateRequest, requireLeadBranchAccess, isLeadAssignee } from "@/lib/api/auth";
import { canViewLead, type ViewableLead } from "@/lib/ai/tools/universal/lib/lead-visibility";
import { getLeadMembership } from "@/lib/leads/branch-membership";
import { shouldRestrictToSelf } from "@/lib/api/permissions";
import { canCreateOrReorderApplications } from "@/lib/api/applications";
import { checkLeadProfileCompleteness } from "@/lib/leads/profile-completeness";
import {
  checkProcessingFeeEntered,
  ownerBypassesApplicationGates,
  OWNER_BYPASS_LABELS,
  recordOwnerGateBypass,
} from "@/lib/leads/applications-readiness";
import { alignStageToCountryPipeline } from "@/lib/applications/pipeline-resolution";
import {
  apiSuccess,
  apiUnauthorized,
  apiForbidden,
  apiNotFound,
  apiError,
  apiValidationError,
} from "@/lib/api/response";
import { validate, required, maxLength } from "@/lib/api/validation";
import { createRequestLogger } from "@/lib/logger";
import { scopedClient } from "@/lib/supabase/scoped";
import { missingMessage } from "@/industries/education-consultancy/features/application-tracking/lib/stage-requirements";
import { missingForStageMove } from "@/lib/applications/stage-gate";
import { offerTypeForNewApplication } from "@/lib/applications/offer-default";
import { appliedDateForNewApplication } from "@/lib/applications/applied-date";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { createAuditLog, emitEvent } from "@/lib/api/audit";
import { canonicalizeDestinationsForTenant } from "@/lib/leads/destination-catalog";
import { normalizeFieldOfStudy, normalizeDegreeLevel } from "@/lib/leads/destination-normalize";
import { touchLeadUpdatedAt } from "@/lib/leads/touch-updated-at";

interface RouteContext {
  params: Promise<{ id: string }>;
}

// GET /api/v1/leads/:id/applications
export async function GET(_request: NextRequest, context: RouteContext) {
  const { id } = await context.params;

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!getFeatureAccess(auth.industryId, FEATURES.APPLICATION_TRACKING)) return apiForbidden();

  const supabase = await createServiceClient();

  // Verify lead exists and belongs to tenant
  const { data: lead } = await supabase
    .from("leads")
    .select("id, assigned_to, branch_id, pipeline_id, list_id")
    .eq("id", id)
    .eq("tenant_id", auth.tenantId)
    .is("deleted_at", null)
    .single();

  if (!lead) return apiNotFound("Lead");

  const leadRow = lead as ViewableLead;

  const db = await scopedClient(auth);
  // Same rule as the lead page itself (GET /api/v1/leads/[id]).
  if (!(await canViewLead(db, auth, leadRow))) return apiNotFound("Lead");
  const { data, error } = await db
    .from("applications")
    .select("*, application_stages!applications_stage_id_fkey(id,name,slug,color,position,terminal_type)")
    .eq("lead_id", id)
    .is("deleted_at", null)
    .order("position", { ascending: true, nullsFirst: false })
    .order("created_at", { ascending: true });

  if (error) return apiError("DB_ERROR", "Failed to fetch applications", 500);

  const apps = (data ?? []) as unknown as Record<string, unknown>[];

  // Attach each application's Notes-tab thread (application_notes) so the lead's
  // unified Activity feed (activities-panel.tsx) can surface them tagged by
  // application — separate plain query rather than a resource-embed, since an
  // embed here would need its own SELECT grant (see CLAUDE.md embed gotcha).
  const appIds = apps.map((a) => a.id as string);
  if (appIds.length > 0) {
    const { data: notesData } = await db
      .from("application_notes")
      .select("id, application_id, content, user_id, user_email, created_at")
      .in("application_id", appIds)
      .order("created_at", { ascending: true });
    const notesByApp = new Map<string, Record<string, unknown>[]>();
    for (const note of (notesData ?? []) as unknown as Record<string, unknown>[]) {
      const appId = note.application_id as string;
      const bucket = notesByApp.get(appId) ?? [];
      bucket.push(note);
      notesByApp.set(appId, bucket);
    }
    for (const app of apps) {
      app.application_notes = notesByApp.get(app.id as string) ?? [];
    }

    // Files on these applications, so the Activity feed can show what was attached (client request, 2026-11-03):
    // `documents` under the note a file was attached to, and `application_documents` for files added straight to
    // the application (no note). Best effort, like the Notes tab's own route: if this lookup fails the notes
    // still load, just without their files — a missing file line must never hide a note.
    // Only for tenants that have the documents feature — the same gate the documents routes apply — so file
    // names never reach a tenant that doesn't use documents.
    const withDocuments = getFeatureAccess(auth.industryId, FEATURES.APPLICANT_DOCUMENTS);
    const { data: docsData, error: docsError } = withDocuments
      ? await db
          .from("applicant_documents")
          .select("id, name, document_type, original_filename, application_id, application_note_id, uploaded_by, created_at")
          .in("application_id", appIds)
          .is("deleted_at", null)
          .order("created_at", { ascending: true })
      : { data: null, error: { message: "documents feature off" } };
    if (!docsError) {
      const byNote = new Map<string, Record<string, unknown>[]>();
      const byApp = new Map<string, Record<string, unknown>[]>();
      for (const doc of (docsData ?? []) as unknown as Record<string, unknown>[]) {
        const noteId = doc.application_note_id as string | null;
        const target = noteId ? byNote : byApp;
        const key = noteId ?? (doc.application_id as string);
        const bucket = target.get(key) ?? [];
        bucket.push(doc);
        target.set(key, bucket);
      }
      for (const app of apps) {
        for (const note of (app.application_notes as Record<string, unknown>[])) {
          note.documents = byNote.get(note.id as string) ?? [];
        }
        app.application_documents = byApp.get(app.id as string) ?? [];
      }
    }
  }

  return apiSuccess(apps);
}

// POST /api/v1/leads/:id/applications — lead is already a prospect; no promote needed
export async function POST(request: NextRequest, context: RouteContext) {
  const { id } = await context.params;
  const requestId = crypto.randomUUID();
  const log = createRequestLogger({ requestId, method: "POST", path: `/api/v1/leads/${id}/applications` });

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!getFeatureAccess(auth.industryId, FEATURES.APPLICATION_TRACKING)) return apiForbidden();

  const supabase = await createServiceClient();

  // Verify lead exists, belongs to tenant
  const { data: lead } = await supabase
    .from("leads")
    .select("id, assigned_to, branch_id, lead_type")
    .eq("id", id)
    .eq("tenant_id", auth.tenantId)
    .is("deleted_at", null)
    .single();

  if (!lead) return apiNotFound("Lead");
  const leadRow = lead as { id: string; assigned_to: string | null; branch_id: string | null; lead_type: string | null };

  // Parent-lead scope check (mirrors the GET scope check on this same route)
  const membership = await getLeadMembership(supabase, auth.tenantId, id);
  if (
    shouldRestrictToSelf(auth.permissions) &&
    !isLeadAssignee(auth, leadRow, membership)
  ) {
    return apiNotFound("Lead");
  }
  if (!requireLeadBranchAccess(auth, leadRow, membership)) return apiNotFound("Lead");

  // Write gate: owner/admin · branch-manager of the lead's branch · lead assignee.
  // No auto-assign on create — managers/admins must not silently become the assignee.
  if (!canCreateOrReorderApplications(auth, leadRow)) return apiForbidden();

  // EDGEX-183: owners skip the three create-time gates below. We still evaluate them (read-only) so we know
  // which ones would have blocked — that list becomes the audit note after the create.
  const isOwner = ownerBypassesApplicationGates(auth);
  const bypassed: string[] = [];

  // Consent gate — only enforced if the tenant has an ACTIVE consent template
  const { data: consentTpl } = await supabase.from("consent_templates")
    .select("is_active").eq("tenant_id", auth.tenantId).maybeSingle();
  if ((consentTpl as { is_active: boolean } | null)?.is_active) {
    const { data: signed } = await supabase.from("lead_consents")
      .select("id").eq("tenant_id", auth.tenantId).eq("lead_id", id)
      .eq("status", "signed").is("deleted_at", null).limit(1).maybeSingle();
    if (!signed) {
      if (!isOwner) return apiError("CONSENT_REQUIRED", "Student consent must be signed before creating an application", 409);
      bypassed.push(OWNER_BYPASS_LABELS.consent);
    }
  }

  // Profile-completeness gate — client request 2026-09-23: name/email/phone/
  // the consent-form fields (no documents) must be on file before a lead can formally apply.
  const profileCheck = await checkLeadProfileCompleteness(supabase, auth.tenantId, id);
  if (!profileCheck.complete) {
    if (!isOwner) {
      return apiError(
        "PROFILE_INCOMPLETE",
        `Complete the student profile before creating an application. Missing: ${profileCheck.missing.join(", ")}`,
        409,
      );
    }
    bypassed.push(OWNER_BYPASS_LABELS.profile);
  }

  // Processing-fee gate (client request 2026-11-01): a fee must be entered (reported by a
  // counsellor, paid or waived) — an admin's verification is NOT required.
  if (!(await checkProcessingFeeEntered(supabase, auth.tenantId, id))) {
    if (!isOwner) return apiError("FEE_REQUIRED", "Enter the processing fee before creating an application", 409);
    bypassed.push(OWNER_BYPASS_LABELS.fee);
  }

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return apiError("INVALID_JSON", "Request body must be valid JSON", 400);
  }

  const { valid, errors } = validate(body, {
    university_name: [required("university_name"), maxLength(255)],
    program_name: [required("program_name"), maxLength(255)],
  });
  if (!valid) return apiValidationError(errors);

  const db = await scopedClient(auth);

  // Resolve stage
  let stageId = body.stage_id as string | undefined;
  let stageSlug = "shortlisted";
  let explicitStageName: string | null = null;
  if (!stageId) {
    const { data: defaultStage } = await db
      .from("application_stages")
      .select("id, slug")
      .eq("is_default", true)
      .maybeSingle();
    const ds = defaultStage as { id: string; slug: string } | null;
    if (ds) { stageId = ds.id; stageSlug = ds.slug; }
    else {
      const { data: firstStage } = await db
        .from("application_stages")
        .select("id, slug")
        .order("position", { ascending: true })
        .limit(1)
        .maybeSingle();
      const fs = firstStage as { id: string; slug: string } | null;
      if (fs) { stageId = fs.id; stageSlug = fs.slug; }
    }
  } else {
    const { data: stageCheck } = await db
      .from("application_stages")
      .select("id, slug, name")
      .eq("id", stageId)
      .maybeSingle();
    const sc = stageCheck as { id: string; slug: string; name?: string } | null;
    if (!sc) return apiError("NOT_FOUND", "Application stage not found", 404);
    stageSlug = sc.slug;
    explicitStageName = sc.name ?? null;
  }

  if (!stageId) return apiError("NO_STAGES", "No application stages found for this tenant", 500);

  // Resolve the pipeline from the first declared country (server-side only — never trust a
  // client-supplied pipeline_id) and make sure the stage belongs to it. Shared with the global create route.
  // EDGEX-241: clean ONCE (split, no flags, catalog spelling); the same cleaned list picks the pipeline and is stored.
  const countries = Array.isArray(body.countries) && body.countries.every((c) => typeof c === "string")
    ? await canonicalizeDestinationsForTenant(supabase, auth.tenantId, body.countries as string[])
    : undefined;
  const aligned = await alignStageToCountryPipeline(supabase, db, {
    tenantId: auth.tenantId,
    countries,
    stageId,
    stageSlug,
  });
  stageId = aligned.stageId;
  stageSlug = aligned.stageSlug;
  const pipelineId = aligned.pipelineId ?? undefined;

  // Append to the end of the lead's panel order (position = current max + 1).
  const { data: maxRow } = await db
    .from("applications")
    .select("position")
    .eq("lead_id", leadRow.id)
    .is("deleted_at", null)
    .order("position", { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle();
  const nextPosition = (((maxRow as { position: number | null } | null)?.position ?? -1) + 1);

  const insert: Record<string, unknown> = {
    lead_id: leadRow.id,
    university_name: String(body.university_name).trim(),
    program_name: String(body.program_name).trim(),
    stage_id: stageId,
    status: stageSlug,
    position: nextPosition,
    created_by: auth.userId,
  };
  if (pipelineId) insert.pipeline_id = pipelineId;
  if (body.intake_term) insert.intake_term = String(body.intake_term);
  if (body.countries !== undefined) {
    if (!Array.isArray(body.countries) || !body.countries.every((c) => typeof c === "string")) {
      return apiValidationError({ countries: ["Must be an array of strings"] });
    }
    // Same normalization as leads.destinations — strip decoration, dedupe, never
    // rewrite to a different spelling than the tenant's own catalog.
    insert.countries = countries ?? [];
  }
  if (body.application_deadline) insert.application_deadline = String(body.application_deadline);
  if (body.application_fee_paid !== undefined) insert.application_fee_paid = Boolean(body.application_fee_paid);
  if (body.tuition_fee !== undefined && body.tuition_fee !== null) insert.tuition_fee = Number(body.tuition_fee);
  if (body.deposit_paid !== undefined) insert.deposit_paid = Boolean(body.deposit_paid);
  if (body.offer_letter_url) insert.offer_letter_url = String(body.offer_letter_url);
  if (body.notes) {
    insert.notes = String(body.notes);
    // Attribution for the "Application note" row on the lead Activity timeline
    // (migration 219) — stamped whenever the notes text is written.
    insert.notes_updated_by = auth.userId;
    insert.notes_updated_at = new Date().toISOString();
  }
  if (body.offer_type && ["conditional", "unconditional"].includes(String(body.offer_type))) {
    insert.offer_type = body.offer_type;
  } else if (body.offer_type === undefined) {
    // EDGEX-230: created straight into an offer stage -> the offer type of that stage (never overrides an explicit value).
    const stageOffer = await offerTypeForNewApplication(db, stageId);
    if (stageOffer) insert.offer_type = stageOffer;
  }
  if (body.agent_id) insert.agent_id = String(body.agent_id);
  if (body.applied_date) insert.applied_date = String(body.applied_date);
  // EDGEX-233: created at/after the submit stage with no date sent -> Applied date is today (tenant timezone).
  if (body.applied_date === undefined) {
    const applied = await appliedDateForNewApplication(db, stageId, auth.tenantId);
    if (applied) insert.applied_date = applied;
  }
  if (body.intake_start_date) insert.intake_start_date = String(body.intake_start_date);
  if (body.degree_level) insert.degree_level = normalizeDegreeLevel(String(body.degree_level));
  if (body.field_of_study) insert.field_of_study = normalizeFieldOfStudy(String(body.field_of_study));

  // EDGEX-270: created straight into a later stage (the client named one): the same "still needed" checks as a move from the
  // first active stage. Owners skip them, noted with the other bypasses (EDGEX-183).
  if (body.stage_id) {
    const missing = await missingForStageMove(db, insert, null, { id: stageId });
    if (missing.length > 0) {
      if (!isOwner) {
        return apiError("STAGE_REQUIREMENTS", missingMessage(explicitStageName ?? "this stage", missing), 422, { missing: missing.map((m) => ({ field: m.field, label: m.label })) });
      }
      bypassed.push(...missing.map((m) => m.label));
    }
  }

  const { data: created, error } = await db
    .from("applications")
    .insert(insert)
    .select("*, application_stages!applications_stage_id_fkey(id,name,slug,color,position,terminal_type)")
    .single();

  if (error) {
    log.error({ error }, "Failed to create application");
    return apiError("DB_ERROR", "Failed to create application", 500);
  }

  const createdRow = created as unknown as { id: string };

  await Promise.all([
    createAuditLog({
      tenantId: auth.tenantId,
      userId: auth.userId,
      action: "application.created",
      entityType: "application",
      entityId: createdRow.id,
      requestId,
    }),
    emitEvent({
      tenantId: auth.tenantId,
      type: "application.created",
      entityType: "application",
      entityId: createdRow.id,
      requestId,
    }),
    // Keep "Updated At" reflecting real activity, not just direct field edits.
    touchLeadUpdatedAt(supabase, auth.tenantId, leadRow.id),
  ]);

  // EDGEX-183: audit note only when an owner actually skipped a check that would have blocked.
  await recordOwnerGateBypass(auth, leadRow.id, bypassed, requestId);
  log.info({ applicationId: createdRow.id }, "Application created via lead panel");
  return apiSuccess(created, 201);
}
