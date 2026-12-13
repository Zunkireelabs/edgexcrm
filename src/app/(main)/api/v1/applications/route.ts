import { NextRequest } from "next/server";
import { authenticateRequest, requireLeadBranchAccess } from "@/lib/api/auth";
import {
  apiSuccess,
  apiPaginated,
  apiUnauthorized,
  apiForbidden,
  apiError,
  apiValidationError,
  apiNotFound,
} from "@/lib/api/response";
import { validate, required, maxLength } from "@/lib/api/validation";
import { createRequestLogger } from "@/lib/logger";
import { scopedClient } from "@/lib/supabase/scoped";
import { offerTypeForNewApplication } from "@/lib/applications/offer-default";
import { appliedDateForNewApplication } from "@/lib/applications/applied-date";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { EMPTY_TREE } from "@/lib/filters/types";
import { resolveApplicationsScope } from "@/industries/education-consultancy/features/application-tracking/lib/applications-scope";
import { runApplicationsQuery, type ApplicationsBuilder } from "@/industries/education-consultancy/features/application-tracking/lib/applications-query";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { createAuditLog, emitEvent } from "@/lib/api/audit";
import { shouldRestrictToSelf, canManageApplications } from "@/lib/api/permissions";
import { getLeadMembership } from "@/lib/leads/branch-membership";
import { checkLeadProfileCompleteness } from "@/lib/leads/profile-completeness";
import {
  checkProcessingFeeEntered,
  ownerBypassesApplicationGates,
  OWNER_BYPASS_LABELS,
  recordOwnerGateBypass,
} from "@/lib/leads/applications-readiness";
import { missingMessage } from "@/industries/education-consultancy/features/application-tracking/lib/stage-requirements";
import { missingForStageMove } from "@/lib/applications/stage-gate";
import { alignStageToCountryPipeline } from "@/lib/applications/pipeline-resolution";
import { canonicalizeDestinationsForTenant } from "@/lib/leads/destination-catalog";
import { normalizeFieldOfStudy, normalizeDegreeLevel } from "@/lib/leads/destination-normalize";

// GET keeps its response shape and params (stage_id, status, country, lead_id, assigned_to, page,
// pageSize) but scopes through the ONE rule the board uses (EDGEX-141 Phase 3, B1):
// resolveApplicationsScope (own = collaborator-aware visible leads; branch = branch members; all)
// and runApplicationsQuery's chunked, paged reads. Before this, own scope used leads.assigned_to only
// (missing collaborator-visible leads, one unbounded `.in("lead_id", …)`), and branch scope was
// missing entirely (a branch user got every application in the tenant).
const LIST_SELECT =
  "*, leads!applications_lead_id_fkey(id,first_name,last_name,email), application_stages!applications_stage_id_fkey(id,name,slug,color,position,terminal_type)";
const ORDER_SELECT = "id, created_at, leads!applications_lead_id_fkey!inner(id)";

export async function GET(request: NextRequest) {
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!getFeatureAccess(auth.industryId, FEATURES.APPLICATION_TRACKING)) return apiForbidden();

  const { searchParams } = new URL(request.url);

  const stageId = searchParams.get("stage_id");
  const status = searchParams.get("status");
  const country = searchParams.get("country");
  const leadId = searchParams.get("lead_id");
  const assignedTo = searchParams.get("assigned_to");
  const page = Math.max(1, parseInt(searchParams.get("page") ?? "1", 10) || 1);
  const pageSize = Math.min(100, Math.max(1, parseInt(searchParams.get("pageSize") ?? "50", 10) || 50));

  const supabase = await createServiceClient();
  const userClient = await createClient();
  const resolved = await resolveApplicationsScope({ user: userClient, service: supabase }, auth);
  if (resolved.error) {
    console.error("[api/applications] own-scope lead visibility query failed", { tenantId: auth.tenantId, userId: auth.userId, error: resolved.error });
  }

  // The assigned_to param is honoured for wider scopes only (an own-scope caller sees their own set).
  const refine = (b: ApplicationsBuilder): ApplicationsBuilder => {
    let q = b;
    if (stageId) q = q.eq("stage_id", stageId);
    if (status) q = q.eq("status", status);
    if (country) q = q.contains("countries", [country]);
    if (leadId) q = q.eq("lead_id", leadId);
    if (assignedTo && resolved.kind !== "own") q = q.eq("assigned_to", assignedTo);
    return q;
  };

  // 1) The ordered id index of everything in scope (paged + chunked, never capped at 1000).
  const index = await runApplicationsQuery({
    supabase, tenantId: auth.tenantId, scope: resolved.scope, tree: EMPTY_TREE, refine,
    ctx: { tz: "UTC", now: new Date(), industryId: auth.industryId, permissions: {} },
    mode: "rows", select: ORDER_SELECT, sort: "newest",
  });
  if (!index.ok || index.mode !== "rows") return apiError("DB_ERROR", "Failed to fetch applications", 500);

  const total = index.rows.length;
  const from = (page - 1) * pageSize;
  const pageIds = index.rows.slice(from, from + pageSize).map((r) => r.id);

  // 2) Full rows for this page only, in index order.
  let data: Record<string, unknown>[] = [];
  if (pageIds.length > 0) {
    const { data: rows, error } = await supabase
      .from("applications")
      .select(LIST_SELECT)
      .eq("tenant_id", auth.tenantId)
      .in("id", pageIds)
      .is("deleted_at", null);
    if (error) return apiError("DB_ERROR", "Failed to fetch applications", 500);
    const byId = new Map(((rows ?? []) as unknown as Record<string, unknown>[]).map((r) => [String(r.id), r]));
    data = pageIds.map((id) => byId.get(id)).filter((r): r is Record<string, unknown> => !!r);
  }

  return apiPaginated(data, {
    page,
    pageSize,
    total,
    totalPages: Math.ceil(total / pageSize),
  });
}

export async function POST(request: NextRequest) {
  const requestId = crypto.randomUUID();
  const log = createRequestLogger({ requestId, method: "POST", path: "/api/v1/applications" });

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!getFeatureAccess(auth.industryId, FEATURES.APPLICATION_TRACKING)) return apiForbidden();

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return apiError("INVALID_JSON", "Request body must be valid JSON", 400);
  }

  const { valid, errors } = validate(body, {
    lead_id: [required("lead_id")],
    university_name: [required("university_name"), maxLength(255)],
    program_name: [required("program_name"), maxLength(255)],
  });
  if (!valid) return apiValidationError(errors);

  const supabase = await createServiceClient();
  const db = await scopedClient(auth);

  // Verify lead exists and belongs to this tenant
  const { data: lead } = await supabase
    .from("leads")
    .select("id, lead_type, assigned_to, branch_id")
    .eq("id", String(body.lead_id))
    .eq("tenant_id", auth.tenantId)
    .is("deleted_at", null)
    .maybeSingle();
  if (!lead) return apiNotFound("Lead");

  // Parent-lead scope check: actor may only write to a lead they can access
  const leadRow = lead as unknown as { id: string; lead_type: string | null; assigned_to: string | null; branch_id: string | null };
  const membership = await getLeadMembership(supabase, auth.tenantId, leadRow.id);
  if (
    shouldRestrictToSelf(auth.permissions) &&
    !(
      leadRow.assigned_to === auth.userId ||
      membership.some((m: { assigned_to: string | null }) => m.assigned_to === auth.userId)
    )
  ) {
    return apiNotFound("Lead");
  }
  if (!requireLeadBranchAccess(auth, leadRow, membership)) return apiNotFound("Lead");

  // Standalone board create gate — the coarse canManageApplications flag (spec §8:
  // the standalone board is out of scope for the branch/assignee-aware model). The
  // lead-detail PANEL route uses canCreateOrReorderApplications instead.
  if (!canManageApplications(auth.permissions)) return apiForbidden();

  // EDGEX-183: owners skip the three create-time gates below. We still evaluate them (read-only) so we know
  // which ones would have blocked — that list becomes the audit note after the create.
  const isOwner = ownerBypassesApplicationGates(auth);
  const bypassed: string[] = [];

  // Consent gate — only enforced if the tenant has an ACTIVE consent template
  const { data: consentTpl } = await supabase.from("consent_templates")
    .select("is_active").eq("tenant_id", auth.tenantId).maybeSingle();
  if ((consentTpl as { is_active: boolean } | null)?.is_active) {
    const { data: signed } = await supabase.from("lead_consents")
      .select("id").eq("tenant_id", auth.tenantId).eq("lead_id", leadRow.id)
      .eq("status", "signed").is("deleted_at", null).limit(1).maybeSingle();
    if (!signed) {
      if (!isOwner) return apiError("CONSENT_REQUIRED", "Student consent must be signed before creating an application", 409);
      bypassed.push(OWNER_BYPASS_LABELS.consent);
    }
  }

  // Profile-completeness gate — client request 2026-09-23: name/email/phone/
  // the consent-form fields (no documents) must be on file before a lead can formally apply.
  const profileCheck = await checkLeadProfileCompleteness(supabase, auth.tenantId, leadRow.id);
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
  if (!(await checkProcessingFeeEntered(supabase, auth.tenantId, leadRow.id))) {
    if (!isOwner) return apiError("FEE_REQUIRED", "Enter the processing fee before creating an application", 409);
    bypassed.push(OWNER_BYPASS_LABELS.fee);
  }

  // Resolve stage: use supplied stage_id or default to the 'shortlisted' (is_default) stage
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

  // The stage must belong to the first declared country's pipeline — same server-side rule as the
  // per-lead route, so a stage from another pipeline can never be stored (the UI only offers matching
  // ones, but the API must not rely on that).
  let pipelineId: string | null = null;
  // EDGEX-241: clean the countries ONCE (split, no flags, catalog spelling) and use the cleaned list for BOTH the pipeline
  // alignment and the stored value, so "🇬🇧 UK, India" / "uk" pick the same pipeline as "UK".
  const cleanedCountries = Array.isArray(body.countries) && body.countries.every((c) => typeof c === "string")
    ? await canonicalizeDestinationsForTenant(supabase, auth.tenantId, body.countries as string[])
    : undefined;
  if (cleanedCountries) {
    const aligned = await alignStageToCountryPipeline(supabase, db, {
      tenantId: auth.tenantId,
      countries: cleanedCountries,
      stageId,
      stageSlug,
    });
    stageId = aligned.stageId;
    stageSlug = aligned.stageSlug;
    pipelineId = aligned.pipelineId;
  }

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
  // Stamped server-side from the country's pipeline (never a client-supplied id), same as the per-lead route.
  if (pipelineId) insert.pipeline_id = pipelineId;
  if (body.intake_term) insert.intake_term = String(body.intake_term);
  if (body.countries !== undefined) {
    if (!Array.isArray(body.countries) || !body.countries.every((c) => typeof c === "string")) {
      return apiValidationError({ countries: ["Must be an array of strings"] });
    }
    // Same normalization as leads.destinations — strip decoration, dedupe, never
    // rewrite to a different spelling than the tenant's own catalog.
    insert.countries = cleanedCountries ?? [];
  }
  if (body.application_deadline) insert.application_deadline = String(body.application_deadline);
  if (body.application_fee_paid !== undefined) insert.application_fee_paid = Boolean(body.application_fee_paid);
  if (body.tuition_fee !== undefined && body.tuition_fee !== null) insert.tuition_fee = Number(body.tuition_fee);
  if (body.deposit_paid !== undefined) insert.deposit_paid = Boolean(body.deposit_paid);
  if (body.offer_letter_url) insert.offer_letter_url = String(body.offer_letter_url);
  if (body.notes) insert.notes = String(body.notes);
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
    .select("*, leads!applications_lead_id_fkey(id,first_name,last_name,email), application_stages!applications_stage_id_fkey(id,name,slug,color,position,terminal_type)")
    .single();

  if (error) {
    log.error({ error }, "Failed to create application");
    return apiError("DB_ERROR", "Failed to create application", 500);
  }

  const createdRow = created as unknown as { id: string };
  const auditEvents: Promise<unknown>[] = [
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
  ];

  // Auto-promote lead to 'prospect' if not already (global board path)
  if (leadRow.lead_type !== "prospect") {
    const { error: promoteError } = await db
      .from("leads")
      .update({ lead_type: "prospect" })
      .eq("id", leadRow.id);

    if (!promoteError) {
      auditEvents.push(
        createAuditLog({
          tenantId: auth.tenantId,
          userId: auth.userId,
          action: "lead.promoted_to_prospect",
          entityType: "lead",
          entityId: leadRow.id,
          changes: { patch: { old: { lead_type: leadRow.lead_type }, new: { lead_type: "prospect" } } },
          requestId,
        }),
        emitEvent({
          tenantId: auth.tenantId,
          type: "lead.promoted_to_prospect",
          entityType: "lead",
          entityId: leadRow.id,
          requestId,
          payload: { trigger: "application.created", application_id: createdRow.id },
        })
      );
    } else {
      log.error({ error: promoteError }, "Failed to auto-promote lead to prospect");
    }
  }

  await Promise.all(auditEvents);
  // EDGEX-183: audit note only when an owner actually skipped a check that would have blocked.
  await recordOwnerGateBypass(auth, leadRow.id, bypassed, requestId);
  log.info({ applicationId: createdRow.id }, "Application created");
  return apiSuccess(created, 201);
}
