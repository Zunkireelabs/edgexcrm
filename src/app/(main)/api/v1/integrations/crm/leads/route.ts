import { refusedOutsideKey } from "@/lib/leads/server-keys";
import { normalizeLegacySource } from "@/lib/leads/source-mapping";
import { NextRequest } from "next/server";
import { requestSmartAssignment } from "@/industries/education-consultancy/features/home/server/assignment/request";
import {
  gateIntegrationRequest,
  buildLookupMaps,
  normalizeLead,
  logIntegrationAudit,
  emitIntegrationEvent,
  withIntegrationErrorBoundary,
} from "@/lib/api/integration-helpers";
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
import { resolveLeadPipelineAndStage } from "@/lib/leads/pipeline-resolution";
import {
  apiSuccess,
  apiValidationError,
  apiServiceUnavailable,
} from "@/lib/api/response";
import { assignDisplayIds } from "@/lib/leads/assign-display-ids";
import { resolveLeadBranch } from "@/lib/leads/branch-resolution";
import { syncOriginMembership } from "@/lib/leads/branch-membership";
import { requirePermission } from "@/lib/api/integration-permissions";
import { validate, required, isEmail } from "@/lib/api/validation";
import { buildIlikeOrFilter } from "@/lib/api/search-filter";
import type { Lead } from "@/types/database";
import { dispatchNotificationEmail, newLeadEvent } from "@/lib/email/notify";

// GET /api/v1/integrations/crm/leads
export const GET = withIntegrationErrorBoundary(async function GET(request: NextRequest) {
  const gate = await gateIntegrationRequest(request);
  if (!gate.ok) return gate.response;
  const { ctx } = gate;

  const denied = requirePermission(ctx.auth, "read");
  if (denied) return denied;

  const searchParams = request.nextUrl.searchParams;
  const stageId = searchParams.get("stage_id");
  const assignedTo = searchParams.get("assigned_to");
  const email = searchParams.get("email");
  const search = searchParams.get("search");
  const limit = Math.min(100, Math.max(1, parseInt(searchParams.get("limit") || "50", 10)));
  const offset = Math.max(0, parseInt(searchParams.get("offset") || "0", 10));

  let query = ctx.supabase
    .from("leads")
    .select("*", { count: "exact" })
    .eq("tenant_id", ctx.auth.tenantId)
    .is("deleted_at", null);

  if (stageId) {
    query = query.eq("stage_id", stageId);
  }
  if (assignedTo) {
    query = query.eq("assigned_to", assignedTo);
  }
  if (email) {
    // Case-insensitive exact match on email — returns 200 with empty array if none found
    query = query.ilike("email", email);
  }
  if (search) {
    // Sanitised: the term is neutralised to a literal ilike operand so its
    // `, . ( ) "` can't be parsed as PostgREST expression syntax. See
    // src/lib/api/search-filter.ts.
    const searchOr = buildIlikeOrFilter(
      ["first_name", "last_name", "email", "phone"],
      search,
    );
    // A search that sanitises to nothing (e.g. `search=%`) is a request the
    // caller expects to filter — return an empty page, never the whole tenant.
    if (!searchOr) {
      return apiSuccess({ leads: [], total: 0, limit, offset });
    }
    query = query.or(searchOr);
  }

  const { data, error, count } = await query
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  if (error) {
    return apiServiceUnavailable("Failed to fetch leads");
  }

  const { stageMap, userMap } = await buildLookupMaps(ctx.supabase, ctx.auth.tenantId);
  const normalized = (data as Lead[]).map((lead) => normalizeLead(lead, stageMap, userMap));

  return apiSuccess({
    leads: normalized,
    total: count || 0,
    limit,
    offset,
  });
});

// POST /api/v1/integrations/crm/leads
export const POST = withIntegrationErrorBoundary(async function POST(request: NextRequest) {
  const gate = await gateIntegrationRequest(request);
  if (!gate.ok) return gate.response;
  const { ctx } = gate;

  const denied = requirePermission(ctx.auth, "write");
  if (denied) return denied;

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return apiValidationError({ body: ["Invalid JSON body"] });
  }

  const { valid, errors } = validate(body, {
    first_name: [required("first_name")],
    email: [required("email"), isEmail()],
  });
  if (!valid) return apiValidationError(errors);

  const tenantId = ctx.auth.tenantId;

  const { data: tenantRow } = await ctx.supabase
    .from("tenants")
    .select("industry_id")
    .eq("id", tenantId)
    .single();
  const tenantIndustryId = (tenantRow as { industry_id?: string | null } | null)?.industry_id ?? null;

  const normalizedEmail = normalizeEmail(body.email as string);
  const normalizedPhone = normalizePhone((body.phone as string | undefined) ?? null);

  // Idempotency check via header
  const idempotencyKey = request.headers.get("idempotency-key");
  const badKey = refusedOutsideKey(idempotencyKey); // EDGEX-307
  if (badKey) return apiValidationError({ idempotency_key: [badKey] });
  if (idempotencyKey) {
    const { data: existing } = await ctx.supabase
      .from("leads")
      .select("*")
      .eq("tenant_id", tenantId)
      .eq("idempotency_key", idempotencyKey)
      .is("deleted_at", null)
      .single();

    if (existing) {
      const { stageMap, userMap } = await buildLookupMaps(ctx.supabase, tenantId);
      return apiSuccess(normalizeLead(existing as Lead, stageMap, userMap), 200);
    }
  }

  // ── Dedup: identity resolution ──
  const identity = await resolveLeadIdentity(ctx.supabase, {
    tenantId,
    normalizedEmail,
    normalizedPhone,
  });

  if (identity.match === "email" && identity.existingLead) {
    const canonical = identity.existingLead;
    let submissionId: string | undefined;
    try {
      submissionId = await recordSubmission(ctx.supabase, {
        tenantId,
        leadId: canonical.id,
        createdVia: "integration",
        idempotencyKey: idempotencyKey ?? null,
        firstName: (body.first_name as string) || null,
        lastName: (body.last_name as string) || null,
        email: (body.email as string) || null,
        phone: (body.phone as string) || null,
        city: (body.city as string) || null,
        country: (body.country as string) || null,
        normalizedEmail,
        normalizedPhone,
        customFields: (body.custom_fields as Record<string, unknown>) ?? {},
        fileUrls: (body.file_urls as Record<string, unknown>) ?? {},
        intakeSource: (body.intake_source as string) || null,
        intakeMedium: (body.intake_medium as string) || null,
        intakeCampaign: (body.intake_campaign as string) || null,
        rawPayload: body,
        matchedExisting: true,
      });
    } catch { /* non-fatal — canonical lead exists, submission not logged */ }

    const patch = applyCanonicalUpdate(canonical, {
      first_name: (body.first_name as string) || null,
      last_name: (body.last_name as string) || null,
      email: (body.email as string) || null,
      phone: (body.phone as string) || null,
      city: (body.city as string) || null,
      country: (body.country as string) || null,
      custom_fields: body.custom_fields as Record<string, unknown> | undefined,
      file_urls: body.file_urls as Record<string, unknown> | undefined,
    });
    if (Object.keys(patch).length > 0) {
      await ctx.supabase.from("leads").update(patch).eq("id", canonical.id).eq("tenant_id", tenantId);
    }

    void emitSubmissionAudit(ctx.supabase, {
      tenantId,
      leadId: canonical.id,
      submissionId: submissionId ?? null,
      isFirst: false,
      matchedExisting: true,
      formName: null,
      ipAddress: ctx.ip,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
    });
    void touchLastActivity(ctx.supabase, { leadId: canonical.id, tenantId });

    const { stageMap: sm, userMap: um } = await buildLookupMaps(ctx.supabase, tenantId);
    return apiSuccess(normalizeLead(canonical, sm, um), 200);
  }

  // Resolve pipeline + stage
  const resolved = await resolveLeadPipelineAndStage(ctx.supabase, {
    tenantId,
    explicitStageId: typeof body.stage_id === "string" ? body.stage_id : null,
    statusSlug: typeof body.status === "string" ? body.status : null,
    strictStatus: typeof body.status === "string",
  });

  if (!resolved.ok) {
    if (resolved.reason === "invalid_stage") {
      return apiValidationError({ stage_id: ["Invalid stage_id for this tenant"] });
    }
    if (resolved.reason === "invalid_status") {
      return apiValidationError({ status: [`No matching pipeline stage for "${body.status}"`] });
    }
    if (resolved.reason === "no_pipeline") {
      return apiValidationError({ pipeline: ["No default pipeline configured for this tenant"] });
    }
    return apiValidationError({ stage: ["No default pipeline stage configured for this tenant"] });
  }

  // New leads from the API are attributed to the tenant's default branch ("Global" for Admizz), like
  // every other way a lead is created. Tenants with no default branch keep a null branch, as before.
  const creationBranchId = await resolveLeadBranch(ctx.supabase, { tenantId });

  const leadPayload: Record<string, unknown> = {
    tenant_id: tenantId,
    branch_id: creationBranchId,
    pipeline_id: resolved.pipelineId,
    first_name: body.first_name as string,
    last_name: (body.last_name as string) || null,
    email: body.email as string,
    phone: (body.phone as string) || null,
    city: (body.city as string) || null,
    country: (body.country as string) || null,
    status: resolved.statusSlug,
    stage_id: resolved.stageId,
    is_final: true,
    step: 1,
    custom_fields: (body.custom_fields as Record<string, unknown>) || {},
    file_urls: (body.file_urls as Record<string, string>) || {},
    // EDGEX-204: education leads never store a free-text legacy category ("Api", "Form" …): it is mapped to the clean option
    // (source-mapping.ts), with the channel "integration" (only when none was sent). Other industries are unchanged.
    ...(tenantIndustryId === "education_consultancy"
      ? normalizeLegacySource({
          intakeSource: (body.intake_source as string) || "api",
          intakeMedium: (body.intake_medium as string) || "integration",
          intakeAccount: body.intake_account,
          intakeCampaign: body.intake_campaign,
        })
      : {
          intake_source: (body.intake_source as string) || "integration",
          intake_medium: (body.intake_medium as string) || null,
          intake_campaign: (body.intake_campaign as string) || null,
          intake_account: (body.intake_account as string) || null,
        }),
    preferred_contact_method: (body.preferred_contact_method as string) || null,
    ...(idempotencyKey && { idempotency_key: idempotencyKey }),
  };

  const { data: lead, error } = await ctx.supabase
    .from("leads")
    .insert(leadPayload)
    .select()
    .single();

  if (error) {
    if (error.code === "23505") {
      // Idempotency key race
      if (idempotencyKey) {
        const { data: existing } = await ctx.supabase
          .from("leads")
          .select("*")
          .eq("tenant_id", tenantId)
          .eq("idempotency_key", idempotencyKey)
          .is("deleted_at", null)
          .single();
        if (existing) {
          const { stageMap, userMap } = await buildLookupMaps(ctx.supabase, tenantId);
          return apiSuccess(normalizeLead(existing as Lead, stageMap, userMap), 200);
        }
      }
      // Email unique-index race — concurrent insert won; re-lookup and fold
      if (normalizedEmail) {
        const { data: raceMatch } = await ctx.supabase
          .from("leads")
          .select("*")
          .eq("tenant_id", tenantId)
          .eq("normalized_email", normalizedEmail)
          .is("deleted_at", null)
          .eq("is_final", true)
          .order("created_at", { ascending: true })
          .limit(1)
          .maybeSingle();
        if (raceMatch) {
          let raceSubmissionId: string | undefined;
          try {
            raceSubmissionId = await recordSubmission(ctx.supabase, {
              tenantId,
              leadId: (raceMatch as Lead).id,
              createdVia: "integration",
              idempotencyKey: idempotencyKey ?? null,
              email: (body.email as string) || null,
              normalizedEmail,
              normalizedPhone,
              rawPayload: body,
              matchedExisting: true,
            });
          } catch { /* non-fatal */ }
          void emitSubmissionAudit(ctx.supabase, {
            tenantId,
            leadId: (raceMatch as Lead).id,
            submissionId: raceSubmissionId ?? null,
            isFirst: false,
            matchedExisting: true,
            formName: null,
            ipAddress: ctx.ip,
            userAgent: ctx.userAgent,
            requestId: ctx.requestId,
          });
          void touchLastActivity(ctx.supabase, { leadId: (raceMatch as Lead).id, tenantId });
          const { stageMap, userMap } = await buildLookupMaps(ctx.supabase, tenantId);
          return apiSuccess(normalizeLead(raceMatch as Lead, stageMap, userMap), 200);
        }
      }
    }
    return apiServiceUnavailable("Failed to create lead");
  }

  if (creationBranchId) {
    void syncOriginMembership(ctx.supabase, tenantId, (lead as Lead).id, creationBranchId, null).catch(() => {});
  }

  // Assign display ID for education leads (best-effort; null list_id → live → assigns).
  void assignDisplayIds({
    supabase: ctx.supabase,
    tenantId,
    industryId: tenantIndustryId,
    destinationListId: (leadPayload.list_id as string | null | undefined) ?? null,
    leadIds: [(lead as Lead).id],
  }).catch((err) => console.error("[crm/leads] assignDisplayIds failed", err));

  // Email every Owner/Admin about the new lead. Integration leads are created with no stage yet, so "no stage" counts
  // as New Lead here (ticket: "any source"). Brand-new insert only (dedupe returned earlier); never blocks ingestion.
  void dispatchNotificationEmail(newLeadEvent, {
    tenantId,
    leadId: (lead as Lead).id,
    firstName: (lead as Lead).first_name,
    lastName: (lead as Lead).last_name,
    email: (lead as Lead).email,
    phone: (lead as Lead).phone,
    source: (lead as Lead).intake_source || "Integration",
    listId: (leadPayload.list_id as string | null | undefined) ?? null,
    isFinal: true,
    treatNoStageAsNew: true,
  }).catch(() => {});

  // New lead — record submission
  let submissionId: string | undefined;
  try {
    submissionId = await recordSubmission(ctx.supabase, {
      tenantId,
      leadId: (lead as Lead).id,
      createdVia: "integration",
      idempotencyKey: idempotencyKey ?? null,
      firstName: (lead as Lead).first_name,
      lastName: (lead as Lead).last_name,
      email: (lead as Lead).email,
      phone: (lead as Lead).phone,
      city: (lead as Lead).city,
      country: (lead as Lead).country,
      normalizedEmail,
      normalizedPhone,
      customFields: (lead as Lead).custom_fields as Record<string, unknown>,
      fileUrls: (lead as Lead).file_urls as Record<string, unknown>,
      intakeSource: (lead as Lead).intake_source,
      intakeMedium: (lead as Lead).intake_medium,
      intakeCampaign: (lead as Lead).intake_campaign,
      rawPayload: body,
      matchedExisting: false,
    });
  } catch { /* non-fatal — lead created, submission not logged */ }

  // Phone duplicate suggestions — non-fatal, never blocks ingestion
  if (identity.phoneMatchLeadIds.length > 0) {
    try {
      await recordDuplicateSuggestions(ctx.supabase, {
        tenantId,
        leadId: (lead as Lead).id,
        suggestedLeadIds: identity.phoneMatchLeadIds,
        reason: "phone",
      });
    } catch { /* non-fatal */ }
  }

  const { stageMap, userMap } = await buildLookupMaps(ctx.supabase, ctx.auth.tenantId);

  if (submissionId) {
    void touchLastActivity(ctx.supabase, { leadId: (lead as Lead).id, tenantId });
    void emitSubmissionAudit(ctx.supabase, {
      tenantId,
      leadId: (lead as Lead).id,
      submissionId,
      isFirst: true,
      matchedExisting: false,
      formName: null,
      ipAddress: ctx.ip,
      userAgent: ctx.userAgent,
      requestId: ctx.requestId,
    });
  }

  // Smart assignment (only when the tenant turned it on, only for a lead created unassigned). Non-blocking.
  void requestSmartAssignment({ tenantId: ctx.auth.tenantId, leadId: (lead as Lead).id, assignedTo: (lead as Lead).assigned_to });

  await Promise.all([
    // integration.lead.created audit suppressed when lead.submission was recorded (A4: combined display)
    submissionId
      ? Promise.resolve()
      : logIntegrationAudit(ctx, "integration.lead.created", "lead", (lead as Lead).id),
    emitIntegrationEvent(ctx, "lead.created", "lead", (lead as Lead).id, {
      email: (lead as Lead).email,
      stage_id: (lead as Lead).stage_id,
    }),
  ]);

  return apiSuccess(normalizeLead(lead as Lead, stageMap, userMap), 201);
});
