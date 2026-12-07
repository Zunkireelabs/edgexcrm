import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { getClientIp } from "@/lib/api/auth";
import { authenticateIntegrationRequest } from "@/lib/api/integration-auth";
import { validateSubmissionAgainstForm, buildSchemaValidationValues } from "@/lib/leads/form-validation";
import { requirePermission } from "@/lib/api/integration-permissions";
import type { FormStep, FormConfig, Lead } from "@/types/database";
import {
  apiSuccess,
  apiError,
  apiValidationError,
  apiNotFound,
  apiRateLimited,
  apiUnauthorized,
  apiServiceUnavailable,
} from "@/lib/api/response";
import { checkRateLimit, INTEGRATION_LIMIT } from "@/lib/api/rate-limit";
import { createAuditLog, emitEvent } from "@/lib/api/audit";
import { createRequestLogger } from "@/lib/logger";
import {
  upsertThreadNotification,
  getTenantAdminRecipients,
  NotificationTypes,
} from "@/lib/notifications";
import {
  normalizeEmail,
  normalizePhone,
  resolveLeadIdentity,
  applyCanonicalUpdate,
  recordSubmission,
  recordDuplicateSuggestions,
  emitSubmissionAudit,
  touchLastActivity,
} from "@/lib/leads/dedup";
import { reviveArchivedLead } from "@/lib/leads/revive-archived";
import { canonicalizeDestinationsForTenant } from "@/lib/leads/destination-catalog";
import { normalizeLegacyCategory, resolveSubmitAttribution } from "@/lib/leads/source-mapping";
import { resolveLeadPipelineAndStage } from "@/lib/leads/pipeline-resolution";
import { syncOriginMembership } from "@/lib/leads/branch-membership";
import { processEmailForwardRules } from "@/lib/email/email-forward";
import { processFormAutoresponder } from "@/lib/email/form-autoresponder";
import { processFormSmsAutoresponder } from "@/lib/sms/form-autoresponder";
import { dispatchNotificationEmail, newLeadEvent } from "@/lib/email/notify";
import { buildLeadAnswerRows } from "@/lib/email/notify/events/new-lead-answers";
import { assignDisplayIds } from "@/lib/leads/assign-display-ids";
import {
  extractDestinationsFromCustomFields,
  normalizeDestinations,
  resolveFieldOfStudy,
  resolveDegreeLevel,
} from "@/lib/leads/destination-normalize";
import { normalizePhoneForStorage } from "@/lib/phone-utils";
import { requestSmartAssignment } from "@/industries/education-consultancy/features/home/server/assignment/request";
import {
  resolveEmailField,
  foldUnknownFieldsIntoCustomFields,
} from "@/lib/leads/submission-normalize";
import { onLeadsEnteredStageSafe } from "@/industries/_shared/features/outreach/lib/stage-auto-enroll";

const CORS_STATIC_HEADERS = {
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

// corsOrigin meanings:
//   "*"    → wildcard (pre-auth fallback, and keys with no allowlist)
//   string → specific origin to reflect (+ Vary: Origin)
//   null   → omit ACAO entirely (hard-blocked origin path)
function withCors(response: NextResponse, corsOrigin: string | null = "*"): NextResponse {
  if (corsOrigin !== null) {
    response.headers.set("Access-Control-Allow-Origin", corsOrigin);
  }
  if (corsOrigin && corsOrigin !== "*") {
    response.headers.set("Vary", "Origin");
  }
  for (const [key, value] of Object.entries(CORS_STATIC_HEADERS)) {
    response.headers.set(key, value);
  }
  return response;
}

// CORS preflight — permissive because we don't know the key at OPTIONS time
// (Authorization header is absent on preflight); enforcement happens on POST.
export function OPTIONS() {
  return new NextResponse(null, {
    status: 200,
    headers: {
      "Access-Control-Allow-Origin": "*",
      ...CORS_STATIC_HEADERS,
    },
  });
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ tenantSlug: string; formSlug: string }> }
) {
  const { tenantSlug, formSlug } = await params;
  const requestId = crypto.randomUUID();
  const ip = getClientIp(request);
  const userAgent = request.headers.get("user-agent") || null;
  const log = createRequestLogger({
    requestId,
    method: "POST",
    path: `/api/public/submit/${tenantSlug}/${formSlug}`,
    ip,
  });

  // ── 1. Authenticate with API key ──
  const authResult = await authenticateIntegrationRequest(request);
  if (!authResult.success) {
    return withCors(apiUnauthorized()); // pre-auth: permissive wildcard
  }

  // ── 2. Rate limit by integration key ──
  const rateResult = await checkRateLimit(
    `integration:${authResult.context.integrationKeyId}`,
    INTEGRATION_LIMIT
  );
  if (!rateResult.allowed) {
    return withCors(apiRateLimited(rateResult.retryAfterSeconds)); // pre-origin-check: wildcard
  }

  // ── 2a. Per-key origin enforcement ──
  // CORS preflights arrive without Authorization, so enforcement must happen here on the actual POST.
  const reqOrigin = request.headers.get("origin");
  const allow = authResult.context.allowedOrigins;
  let corsOrigin: string | null = "*"; // default: wildcard (no allowlist on this key)
  if (allow && allow.length > 0) {
    if (reqOrigin) {
      if (allow.includes(reqOrigin)) {
        corsOrigin = reqOrigin; // reflect allowed origin
      } else {
        // Hard block — disallowed browser origin; no lead will be created
        return withCors(
          apiError("FORBIDDEN", "Origin not allowed for this API key", 403),
          null
        );
      }
    } else {
      // No Origin header → server-side caller (curl, backend); CORS N/A, allow through
      corsOrigin = null;
    }
  }

  // Convenience wrapper so all post-auth returns carry the resolved CORS origin
  const cors = (r: NextResponse) => withCors(r, corsOrigin);

  // ── 3. Parse body ──
  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return cors(apiValidationError({ body: ["Invalid JSON body"] }));
  }

  const supabase = await createServiceClient();

  // ── 4. Lookup tenant by slug ──
  const { data: tenant } = await supabase
    .from("tenants")
    .select("id, name, slug, industry_id")
    .eq("slug", tenantSlug)
    .single();

  if (!tenant) {
    return cors(apiNotFound("Tenant"));
  }

  // ── 5. Verify API key belongs to this tenant ──
  if (authResult.context.tenantId !== tenant.id) {
    log.warn(
      { keyTenant: authResult.context.tenantId, urlTenant: tenant.id },
      "API key tenant mismatch"
    );
    return cors(
      apiError("FORBIDDEN", "API key does not belong to this tenant", 403)
    );
  }

  // ── 6a. Enforce write permission ──
  const denied = requirePermission(authResult.context, "write");
  if (denied) return cors(denied as NextResponse);

  // ── 6. Lookup form config ──
  const { data: formConfig } = await supabase
    .from("form_configs")
    .select("id, tenant_id, slug, name, steps, attribution, target_pipeline_id, autoresponder")
    .eq("tenant_id", tenant.id)
    .eq("slug", formSlug)
    .eq("is_active", true)
    .single();

  if (!formConfig) {
    return cors(apiNotFound("Form"));
  }

  // ── 6b. Per-form key binding check ──
  if (authResult.context.formId && authResult.context.formId !== formConfig.id) {
    return cors(apiError("FORBIDDEN", "API key is not authorized for this form", 403));
  }

  // ── 7. Idempotency check ──
  const idempotencyKey = body.idempotency_key as string | undefined;
  if (idempotencyKey) {
    const { data: existing } = await supabase
      .from("leads")
      .select("id, first_name, last_name, email, status, created_at")
      .eq("tenant_id", tenant.id)
      .eq("idempotency_key", idempotencyKey)
      .is("deleted_at", null)
      .single();

    if (existing) {
      log.info({ leadId: existing.id }, "Idempotent duplicate — returning existing");
      return cors(apiSuccess({ lead_id: existing.id, duplicate: true }, 200));
    }
  }

  // ── 8. Resolve pipeline + entry stage ──
  const resolved = await resolveLeadPipelineAndStage(supabase, { tenantId: tenant.id, formConfig, log });

  if (!resolved.ok) {
    if (resolved.reason === "no_pipeline") {
      return cors(apiServiceUnavailable("Tenant pipeline not configured"));
    }
    return cors(apiServiceUnavailable("Pipeline stage not configured"));
  }

  // ── 9. Normalize phone — the public-form widget now sends the
  // country-code-prefixed string directly (picked via the phone field's own
  // country dropdown); this is a server-side backstop for that and for
  // integration callers that post a bare local number.
  const phone = normalizePhoneForStorage(String(body.phone || "").trim() || null);

  // ── Mode B schema validation — log-only, never rejects ──
  if (formConfig.steps && (formConfig.steps as unknown[]).length > 0) {
    const schemaResult = validateSubmissionAgainstForm(
      formConfig.steps as FormStep[],
      buildSchemaValidationValues(body)
    );
    if (!schemaResult.valid) {
      log.warn(
        { formId: formConfig.id, formSlug, errors: schemaResult.errors },
        "Mode B submission failed schema validation (log-only, not rejected)"
      );
    }
  }

  // Resolve email: try the canonical `email` key first, then a short list of known
  // synonyms an external site's own form JS might use instead (e.g. "work_email") —
  // see submission-normalize.ts for why this exists.
  const emailResolution = resolveEmailField(body);
  const resolvedEmail = emailResolution.value;

  // Fold any top-level key that isn't part of our recognized contract into custom_fields,
  // so a caller that doesn't nest its extra questions under custom_fields (as-is, common
  // for hand-built external integrations) doesn't silently lose that data. Computed before
  // the destinations/field-of-study/degree-level resolution below so those also see
  // synonym keys a caller sent unnested instead of inside body.custom_fields.
  //
  // Only excludes the ONE synonym key that actually resolved to `email` (if any) — not the
  // whole EMAIL_SYNONYM_KEYS list. Excluding the whole list would silently drop a distinct
  // second address (e.g. a submission with both `email` and its own separate
  // `business_email`): the synonym value would be excluded from custom_fields for being a
  // "known" key, yet never promoted anywhere either, since `email` already won.
  const resolvedCustomFields = foldUnknownFieldsIntoCustomFields(
    body,
    emailResolution.sourceKey && emailResolution.sourceKey !== "email" ? [emailResolution.sourceKey] : []
  );

  // Resolve destinations: prefer an explicit `destinations` array field, else fall back to
  // whatever synonym key this form's destination question actually used (education_consultancy
  // only — see docs/DESTINATION-COLUMN-DISPLAY-FIX-BRIEF.md for why this fallback exists).
  // Both branches now run through the same normalizeDestinations() cleanup (strip decoration,
  // canonicalize aliases) — previously only the synonym-key fallback got it, so a form using
  // the real `destinations` key directly stored whatever raw text (incl. a flag emoji) an
  // admin had typed into that option's value, unlike a form using an older synonym key.
  const explicitDestinations = Array.isArray(body.destinations) ? (body.destinations as string[]) : [];
  const rawResolvedDestinations = explicitDestinations.length > 0
    ? normalizeDestinations(explicitDestinations)
    : tenant.industry_id === "education_consultancy"
      ? extractDestinationsFromCustomFields(resolvedCustomFields)
      : [];
  // Re-spell in the tenant's own catalog spelling ("uk" -> "UK") so the lead matches the pickers / Add Application list
  // (client report, Nov 2026). Education tenants only; fail-safe — a catalog lookup problem never blocks a submission.
  const resolvedDestinations = tenant.industry_id === "education_consultancy"
    ? await canonicalizeDestinationsForTenant(supabase, tenant.id, rawResolvedDestinations)
    : rawResolvedDestinations;

  // Same normalization for field_of_study/degree_level — degree_level was previously never
  // read at all in this route, so a form using any key name for that question silently lost
  // the answer at write time.
  const resolvedFieldOfStudy = resolveFieldOfStudy(
    body.field_of_study as string | null | undefined,
    resolvedCustomFields
  );
  const resolvedDegreeLevel = resolveDegreeLevel(
    body.degree_level as string | null | undefined,
    resolvedCustomFields
  );

  // ── 10. Dedup: resolve identity ──
  const normalizedEmail = normalizeEmail(resolvedEmail);
  const normalizedPhone = normalizePhone(phone);
  const identity = await resolveLeadIdentity(supabase, {
    tenantId: tenant.id,
    normalizedEmail,
    normalizedPhone,
  });

  if (identity.match === "email" && identity.existingLead) {
    const canonical = identity.existingLead;
    let submissionId: string | undefined;
    try {
      submissionId = await recordSubmission(supabase, {
        tenantId: tenant.id,
        leadId: canonical.id,
        formConfigId: formConfig.id,
        createdVia: "public_form",
        idempotencyKey: idempotencyKey ?? null,
        firstName: (body.first_name as string) || null,
        lastName: (body.last_name as string) || null,
        email: resolvedEmail,
        phone,
        city: (body.city as string) || null,
        country: (body.country as string) || null,
        normalizedEmail,
        normalizedPhone,
        customFields: resolvedCustomFields,
        fileUrls: (body.file_urls as Record<string, unknown>) ?? {},
        intakeSource: tenant.industry_id === "education_consultancy"
          ? normalizeLegacyCategory((body.intake_source as string) || (formConfig.attribution?.default_source ?? null))
          : (body.intake_source as string) || (formConfig.attribution?.default_source ?? null),
        intakeMedium: (body.intake_medium as string) || (formConfig.attribution?.default_medium ?? null),
        intakeCampaign: (body.intake_campaign as string) || (formConfig.attribution?.default_campaign ?? null),
        entityId: (body.entity_id as string) || null,
        rawPayload: body,
        matchedExisting: true,
      });
    } catch { /* non-fatal — canonical lead exists, submission not logged */ }

    const patch = applyCanonicalUpdate(canonical, {
      first_name: (body.first_name as string) || null,
      last_name: (body.last_name as string) || null,
      email: resolvedEmail,
      phone,
      city: (body.city as string) || null,
      country: (body.country as string) || null,
      entity_id: (body.entity_id as string) || null,
      custom_fields: resolvedCustomFields,
      file_urls: (body.file_urls as Record<string, unknown>) ?? {},
      destinations: resolvedDestinations,
      field_of_study: resolvedFieldOfStudy,
      degree_level: resolvedDegreeLevel,
      tags: Array.isArray(body.tags) ? (body.tags as string[]) : [],
    });
    if (Object.keys(patch).length > 0) {
      await supabase.from("leads").update(patch).eq("id", canonical.id).eq("tenant_id", tenant.id);
    }

    const canonicalId = canonical.id;
    void emitSubmissionAudit(supabase, {
      tenantId: tenant.id,
      leadId: canonicalId,
      submissionId: submissionId ?? null,
      isFirst: false,
      matchedExisting: true,
      formName: (formConfig as { name?: string }).name ?? null,
      ipAddress: ip,
      userAgent,
      requestId,
    });
    void touchLastActivity(supabase, { leadId: canonicalId, tenantId: tenant.id });

    // An ARCHIVED lead that re-registers goes back to "New" (where a brand-new form lead lands) instead of sitting
    // unseen in Archive. Never throws — a failure leaves the lead exactly as it was, like any resubmission.
    let revived = false;
    try {
      const result = await reviveArchivedLead(supabase, {
        tenantId: tenant.id,
        lead: { id: canonicalId, list_id: canonical.list_id ?? null, assigned_to: canonical.assigned_to ?? null },
        formTargetListId: formConfig.attribution?.target_list_id ?? null,
        landing: { pipelineId: resolved.pipelineId, stageId: resolved.stageId, statusSlug: resolved.statusSlug },
        requestId,
        ipAddress: ip,
        userAgent,
      });
      revived = result.revived;
    } catch (err) {
      log.error({ err }, "Failed to move re-registered archived lead back to New");
    }

    (async () => {
      try {
        const fn = (body.first_name as string | null) || null;
        const ln = (body.last_name as string | null) || null;
        const leadName = `${fn || ""} ${ln || ""}`.trim() || "A lead";
        const title = revived ? "Archived lead re-registered" : "Resubmission from existing lead";
        // A revived lead tells the previous owner AND the admins — the owner of an archived lead is often not
        // watching it, which is how re-interested leads were being missed.
        const recipients = new Set<string>();
        if (canonical.assigned_to) recipients.add(canonical.assigned_to);
        if (revived || !canonical.assigned_to) {
          for (const adminId of await getTenantAdminRecipients(supabase, tenant.id)) recipients.add(adminId);
        }
        await Promise.all(
          [...recipients].map((userId) =>
            upsertThreadNotification({
              tenantId: tenant.id,
              userId,
              type: NotificationTypes.LEAD_CREATED,
              title,
              message: leadName,
              link: `/leads/${canonicalId}`,
            })
          )
        );
      } catch (err) {
        log.error({ err }, "Failed to send resubmission notification");
      }
    })();

    void processEmailForwardRules({
      tenantId: tenant.id,
      lead: canonical as Lead,
      newStageId: resolved.stageId,
    }).catch((err) => log.error({ err }, "Email rule on resubmit failed"));

    void processFormAutoresponder(
      formConfig as FormConfig,
      { ...canonical, ...patch } as Lead,
      { isResubmission: true, tenant: { name: tenant.name } }
    ).catch(() => {});
    void processFormSmsAutoresponder(
      formConfig as FormConfig,
      { ...canonical, ...patch } as Lead,
      { isResubmission: true }
    ).catch(() => {});

    return cors(apiSuccess({ lead_id: canonicalId, deduped: true }, 200));
  }

  // Resolve intake list for brand-new leads — any tenant with lead-lists (education + travel).
  // Dedup path already returned above, so this only applies to brand-new inserts.
  // Falls back to null silently if no intake list exists.
  let intakeListId: string | null = null;
  {
    const { data: intakeList } = await supabase
      .from("lead_lists")
      .select("id")
      .eq("tenant_id", tenant.id)
      .eq("is_intake", true)
      .limit(1)
      .maybeSingle();
    intakeListId = intakeList?.id ?? null;
  }

  // List Routing: if this form targets a specific list (set in the Routing tab and
  // stored in attribution.target_list_id), route new leads into that list instead
  // of the default intake list — but only if the list belongs to this tenant.
  let routedListId: string | null = intakeListId;
  const targetListId = formConfig.attribution?.target_list_id ?? null;
  if (targetListId) {
    const { data: targetList } = await supabase
      .from("lead_lists")
      .select("id")
      .eq("id", targetListId)
      .eq("tenant_id", tenant.id)
      .maybeSingle();
    if (targetList) routedListId = targetListId;
  }

  // ── 11. Insert lead ──
  // Resolve the tenant's default branch for branch inheritance on new public-form inserts.
  // Uses the is_default column added in migration 060.
  const { data: defaultBranch } = await supabase
    .from("branches")
    .select("id")
    .eq("tenant_id", tenant.id)
    .eq("is_default", true)
    .limit(1)
    .maybeSingle();
  const publicFormBranchId: string | null = defaultBranch?.id ?? null;

  const submitAttribution = resolveSubmitAttribution({
    body,
    customFields: resolvedCustomFields as Record<string, unknown>,
    attribution: formConfig.attribution,
    isEducation: tenant.industry_id === "education_consultancy",
  });

  const leadPayload = {
    tenant_id: tenant.id,
    pipeline_id: resolved.pipelineId,
    stage_id: resolved.stageId,
    status: resolved.statusSlug,
    form_config_id: formConfig.id,
    is_final: true,
    step: 1,
    first_name: body.first_name || null,
    last_name: body.last_name || null,
    email: resolvedEmail,
    phone,
    city: body.city || null,
    country: body.country || null,
    destinations: resolvedDestinations,
    field_of_study: resolvedFieldOfStudy,
    degree_level: resolvedDegreeLevel,
    custom_fields: resolvedCustomFields,
    file_urls: body.file_urls || {},
    entity_id: body.entity_id || null,
    // EDGEX-204: the four profile Source fields (category / channel / page-account / campaign), one pure resolver.
    ...submitAttribution,
    preferred_contact_method: body.preferred_contact_method || null,
    tags: Array.isArray(body.tags) ? body.tags : ["student"],
    branch_id: publicFormBranchId,
    ...(idempotencyKey && { idempotency_key: idempotencyKey }),
    ...(routedListId && { list_id: routedListId }),
  };

  const { data: lead, error } = await supabase
    .from("leads")
    .insert(leadPayload)
    .select("id")
    .single();

  if (error) {
    if (error.code === "23505") {
      // Idempotency key race
      if (idempotencyKey) {
        const { data: existing } = await supabase
          .from("leads")
          .select("id")
          .eq("tenant_id", tenant.id)
          .eq("idempotency_key", idempotencyKey)
          .is("deleted_at", null)
          .single();
        if (existing) {
          return cors(apiSuccess({ lead_id: existing.id, duplicate: true }, 200));
        }
      }
      // Email unique-index race — concurrent insert won; fold into winner
      if (normalizedEmail) {
        const { data: raceMatch } = await supabase
          .from("leads")
          .select("id")
          .eq("tenant_id", tenant.id)
          .eq("normalized_email", normalizedEmail)
          .is("deleted_at", null)
          .eq("is_final", true)
          .order("created_at", { ascending: true })
          .limit(1)
          .maybeSingle();
        if (raceMatch) {
          let raceSubmissionId: string | undefined;
          try {
            raceSubmissionId = await recordSubmission(supabase, {
              tenantId: tenant.id,
              leadId: (raceMatch as { id: string }).id,
              formConfigId: formConfig.id,
              createdVia: "public_form",
              idempotencyKey: idempotencyKey ?? null,
              email: resolvedEmail,
              normalizedEmail,
              normalizedPhone,
              rawPayload: body,
              matchedExisting: true,
            });
          } catch { /* non-fatal */ }
          void emitSubmissionAudit(supabase, {
            tenantId: tenant.id,
            leadId: (raceMatch as { id: string }).id,
            submissionId: raceSubmissionId ?? null,
            isFirst: false,
            matchedExisting: true,
            formName: (formConfig as { name?: string }).name ?? null,
            ipAddress: ip,
            userAgent,
            requestId,
          });
          void touchLastActivity(supabase, { leadId: (raceMatch as { id: string }).id, tenantId: tenant.id });
          return cors(apiSuccess({ lead_id: (raceMatch as { id: string }).id, deduped: true }, 200));
        }
      }
    }
    log.error({ err: error }, "Failed to create lead");
    return cors(apiServiceUnavailable("Failed to create lead"));
  }

  log.info({ leadId: lead.id }, "Lead created via public API");

  // Stage auto-enroll: a lead created straight into a stage starts that stage's sequences (best-effort).
  if (routedListId) {
    await onLeadsEnteredStageSafe({ tenantId: tenant.id, leadIds: [lead.id], fromListId: null, toListId: routedListId });
  }

  // Assign display ID for education leads (best-effort; routedListId = null when no intake list).
  if (tenant.industry_id === "education_consultancy") {
    void assignDisplayIds({
      supabase,
      tenantId: tenant.id,
      industryId: tenant.industry_id,
      destinationListId: routedListId,
      leadIds: [lead.id],
    }).catch((err) => log.error({ err }, "assignDisplayIds on public create failed"));
  }

  // Sync origin branch membership (no-op now; Part B wires the default branch)
  void syncOriginMembership(supabase, tenant.id, lead.id, publicFormBranchId, null).catch(() => {});

  // Record submission + fire-and-forget: audit + event + notifications
  const leadId = lead.id;
  const tenantForNotify = tenant;
  const leadPayloadForNotify = leadPayload;

  let submissionId: string | undefined;
  try {
    submissionId = await recordSubmission(supabase, {
      tenantId: tenant.id,
      leadId,
      formConfigId: formConfig.id,
      createdVia: "public_form",
      idempotencyKey: idempotencyKey ?? null,
      firstName: leadPayload.first_name as string | null,
      lastName: leadPayload.last_name as string | null,
      email: leadPayload.email as string | null,
      phone: leadPayload.phone as string | null,
      city: leadPayload.city as string | null,
      country: leadPayload.country as string | null,
      normalizedEmail,
      normalizedPhone,
      customFields: leadPayload.custom_fields as Record<string, unknown>,
      fileUrls: leadPayload.file_urls as Record<string, unknown>,
      intakeSource: leadPayload.intake_source as string | null,
      intakeMedium: leadPayload.intake_medium as string | null,
      intakeCampaign: leadPayload.intake_campaign as string | null,
      entityId: leadPayload.entity_id as string | null,
      rawPayload: body,
      matchedExisting: false,
    });
  } catch (err) {
    log.error({ err }, "Failed to record submission");
  }

  // Phone duplicate suggestions — non-fatal, never blocks ingestion
  if (identity.phoneMatchLeadIds.length > 0) {
    try {
      await recordDuplicateSuggestions(supabase, {
        tenantId: tenant.id,
        leadId,
        suggestedLeadIds: identity.phoneMatchLeadIds,
        reason: "phone",
      });
    } catch { /* non-fatal */ }
  }

  if (submissionId) {
    void touchLastActivity(supabase, { leadId, tenantId: tenant.id });
    void emitSubmissionAudit(supabase, {
      tenantId: tenant.id,
      leadId,
      submissionId,
      isFirst: true,
      matchedExisting: false,
      formName: (formConfig as { name?: string }).name ?? null,
      ipAddress: ip,
      userAgent,
      requestId,
    });
  }

  // Smart assignment (only when the tenant turned it on, only for a lead created unassigned). Non-blocking.
  void requestSmartAssignment({ tenantId: tenant.id, leadId, assignedTo: (lead as { assigned_to?: string | null }).assigned_to });

  Promise.all([
    // lead.created audit suppressed when lead.submission was recorded (A4: combined display)
    submissionId
      ? Promise.resolve()
      : createAuditLog({
          tenantId: tenant.id,
          userId: null,
          action: "lead.created",
          entityType: "lead",
          entityId: leadId,
          changes: {
            source: { old: null, new: "public_api" },
            integration_key: { old: null, new: authResult.context.integrationKeyId },
          },
          ipAddress: ip,
          userAgent,
          requestId,
        }),
    emitEvent({
      tenantId: tenant.id,
      type: "lead.created",
      entityType: "lead",
      entityId: leadId,
      payload: {
        source: "public_api",
        form_slug: formSlug,
        integration_key_id: authResult.context.integrationKeyId,
      },
      requestId,
    }),
    (async () => {
      try {
        const fn = leadPayloadForNotify.first_name as string | null;
        const ln = leadPayloadForNotify.last_name as string | null;
        const leadName = `${fn || ""} ${ln || ""}`.trim() || "A lead";
        const adminIds = await getTenantAdminRecipients(supabase, tenantForNotify.id);
        await Promise.all(
          adminIds.map((adminId) =>
            upsertThreadNotification({
              tenantId: tenantForNotify.id,
              userId: adminId,
              type: NotificationTypes.LEAD_CREATED,
              title: "New lead",
              message: leadName,
              link: `/leads/${leadId}`,
            })
          )
        );
      } catch (err) {
        log.error({ err }, "Failed to create lead.created notification");
      }
    })(),
  ]);

  void processEmailForwardRules({
    tenantId: tenant.id,
    lead: {
      id: leadId,
      first_name: leadPayload.first_name as string | null,
      last_name: leadPayload.last_name as string | null,
      email: leadPayload.email as string | null,
      phone: leadPayload.phone as string | null,
    } as Lead,
    newStageId: resolved.stageId,
  }).catch((err) => log.error({ err }, "Email rule on create failed"));

  void processFormAutoresponder(
    formConfig as FormConfig,
    { ...leadPayload, id: leadId } as Lead,
    { isResubmission: false, tenant: { name: tenant.name } }
  ).catch(() => {});
  void processFormSmsAutoresponder(
    formConfig as FormConfig,
    { ...leadPayload, id: leadId } as Lead,
    { isResubmission: false }
  ).catch(() => {});

  // Email every Owner/Admin that a new lead landed in the New Lead (intake) stage. Only this brand-new-insert path
  // calls it (the dedupe / idempotency-replay paths return earlier); a form routed to another stage is skipped inside
  // the event, and the ledger makes a repeat harmless. Never blocks or fails the submission.
  void dispatchNotificationEmail(newLeadEvent, {
    tenantId: tenant.id,
    leadId,
    firstName: leadPayload.first_name as string | null,
    lastName: leadPayload.last_name as string | null,
    email: leadPayload.email as string | null,
    phone: leadPayload.phone as string | null,
    source: (formConfig as FormConfig).name || "Web form",
    intakeSource: leadPayload.intake_source as string | null | undefined,
    intakeMedium: leadPayload.intake_medium as string | null | undefined,
    intakeCampaign: leadPayload.intake_campaign as string | null | undefined,
    answers: (() => {
      try {
        return buildLeadAnswerRows(formConfig as FormConfig, leadPayload as Record<string, unknown>);
      } catch {
        return [];
      }
    })(),
    listId: routedListId,
    isFinal: true,
  }).catch(() => {});

  return cors(apiSuccess({ lead_id: leadId }, 201));
}
