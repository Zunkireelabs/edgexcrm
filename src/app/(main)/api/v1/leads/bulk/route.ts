import { ensureListPipeline } from "@/lib/leads/ensure-list-pipeline";
import { NextRequest } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { authenticateRequest, requireAdmin, getClientIp } from "@/lib/api/auth";
import { syncOriginMembership } from "@/lib/leads/branch-membership";
import { assignmentBranchTarget, branchMoveOnAssignment } from "@/lib/leads/branch-resolution";
import { isAdminAssignmentTarget, isLeadInManagerBranch } from "@/lib/leads/branch-assign-policy";
import { addLeadCollaborators } from "@/lib/leads/collaborators";
import { assignDisplayIds } from "@/lib/leads/assign-display-ids";
import { onLeadsEnteredStageSafe } from "@/industries/_shared/features/outreach/lib/stage-auto-enroll";
import { getPipelineLandingStage } from "@/lib/leads/pipeline-stage";
import { staysInStage } from "@/lib/leads/stage-move";
import { canAccessList } from "@/lib/api/permissions";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import {
  apiSuccess,
  apiValidationError,
  apiUnauthorized,
  apiForbidden,
  apiServiceUnavailable,
} from "@/lib/api/response";
import { createAuditLog, emitEvent } from "@/lib/api/audit";
import { createRequestLogger } from "@/lib/logger";
import { recordHumanAssignment } from "@/industries/education-consultancy/features/home/server/assignment/outcome-record";
import { createNotificationsExcept, NotificationTypes } from "@/lib/notifications";
import { ASSIGN_CHAIN_POSITIONS, assignableTargetSlugs } from "@/industries/education-consultancy/lead-assignment-chain";
import { sendBulkAssignedEmail } from "@/lib/email/send-lead-assigned";
import { hasProspectQualification, canBypassProspectQualification } from "@/lib/leads/prospect-qualification";
import { BULK_VIA, holderChange, listIdsChange } from "@/lib/leads/stage-move-audit";
import { parseAddTags, unionTags } from "@/lib/leads/tags";
import { clearTagsCacheForTenant } from "@/lib/leads/tags-cache";
import { checkApplicationsReadiness, applicationsGateMessage, applicationsGateApplies } from "@/lib/leads/applications-readiness";

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * PATCH /api/v1/leads/bulk
 * Bulk update leads (e.g., assign to a team member)
 */
export async function PATCH(request: NextRequest) {
  const requestId = crypto.randomUUID();
  const ip = getClientIp(request);
  const userAgent = request.headers.get("user-agent") || null;
  const log = createRequestLogger({
    requestId,
    method: "PATCH",
    path: "/api/v1/leads/bulk",
    ip,
  });

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();

  const isAdmin = requireAdmin(auth);
  const isTeamScoped =
    auth.permissions.leadScope === "team" && auth.permissions.baseTier === "member";
  if (!isAdmin && !isTeamScoped) return apiForbidden();
  // §4.1: team-scoped member with no branchId has no branch scope — disallow bulk ops
  if (isTeamScoped && !auth.branchId) return apiForbidden();

  let body: {
    ids?: string[];
    assigned_to?: string | null;
    branch_id?: string | null;
    list_id?: string | null;
    /** list_id came from the assignee's position, not the user's pick: never move a lead backward. */
    list_auto?: boolean;
    archive_reason?: string;
    /** it_agency: Fit-Qualified → Sales Leads graduation. Labels the audit/event distinctly. */
    graduate?: boolean;
    /** Explicit landing stage within list_id's pipeline (e.g. Archive restore). Falls back to auto-pick when omitted. */
    stage_id?: string;
    /** EDGEX-127: tags to ADD (union into each lead's existing tags). Sent alone, never with other fields. */
    add_tags?: string[];
  };
  try {
    body = await request.json();
  } catch {
    return apiValidationError({ body: ["Invalid JSON body"] });
  }

  // EDGEX-127: validate + normalise add_tags up front (before any DB work).
  let addTags: string[] | undefined;
  if (body.add_tags !== undefined) {
    const parsed = parseAddTags(body.add_tags);
    if (!parsed.ok) return apiValidationError({ add_tags: [parsed.error] });
    if (
      body.assigned_to !== undefined || body.branch_id !== undefined || body.list_id !== undefined ||
      body.stage_id !== undefined || body.archive_reason !== undefined || body.graduate !== undefined || body.list_auto !== undefined
    ) {
      return apiValidationError({ add_tags: ["add_tags cannot be combined with other fields"] });
    }
    addTags = parsed.tags;
  }

  // Validate IDs
  if (!body.ids || !Array.isArray(body.ids) || body.ids.length === 0) {
    return apiValidationError({ ids: ["Must provide an array of lead IDs"] });
  }

  if (body.ids.length > 100) {
    return apiValidationError({ ids: ["Cannot update more than 100 leads at once"] });
  }

  const invalidIds = body.ids.filter((id) => !UUID_REGEX.test(id));
  if (invalidIds.length > 0) {
    return apiValidationError({ ids: ["Invalid UUID format in IDs"] });
  }

  // Validate assigned_to if provided (can be null to unassign)
  if (body.assigned_to !== undefined && body.assigned_to !== null) {
    if (!UUID_REGEX.test(body.assigned_to)) {
      return apiValidationError({ assigned_to: ["Invalid UUID format"] });
    }
  }

  // Validate branch_id if provided (can be null to clear)
  if (body.branch_id !== undefined && body.branch_id !== null) {
    if (!UUID_REGEX.test(body.branch_id)) {
      return apiValidationError({ branch_id: ["Invalid UUID format"] });
    }
  }

  // Validate list_id if provided
  if (body.list_id !== undefined && body.list_id !== null) {
    if (!UUID_REGEX.test(body.list_id)) {
      return apiValidationError({ list_id: ["Invalid UUID format"] });
    }
  }

  if (body.list_auto !== undefined && typeof body.list_auto !== "boolean") {
    return apiValidationError({ list_auto: ["Must be true or false"] });
  }

  // Validate stage_id if provided
  if (body.stage_id !== undefined) {
    if (!UUID_REGEX.test(body.stage_id)) {
      return apiValidationError({ stage_id: ["Invalid UUID format"] });
    }
  }

  const supabase = await createServiceClient();

  // If assigning to someone, verify they are a tenant member
  if (body.assigned_to) {
    const { data: member } = await supabase
      .from("tenant_users")
      .select("id, branch_id, role, positions(slug)")
      .eq("tenant_id", auth.tenantId)
      .eq("user_id", body.assigned_to)
      .single();

    if (!member) {
      return apiValidationError({ assigned_to: ["User is not a member of this tenant"] });
    }

    // §4.2: branch manager may only assign to users in their own branch — or, in education, an admin
    // (always a valid target; the single-lead PATCH already allows it, bulk used to refuse it).
    if (
      isTeamScoped &&
      member.branch_id !== auth.branchId &&
      !isAdminAssignmentTarget(auth.industryId, (member as unknown as { role?: string | null }).role ?? null)
    ) {
      return apiForbidden();
    }

    // Chain check: education chain-position callers (non-admin, non-team-scope) may
    // only assign to their allowed chain targets.
    if (
      auth.industryId === "education_consultancy" &&
      auth.positionSlug != null &&
      ASSIGN_CHAIN_POSITIONS.has(auth.positionSlug) &&
      auth.permissions.baseTier === "member" &&
      !isTeamScoped
    ) {
      const posEmbed = Array.isArray((member as unknown as { positions: unknown }).positions)
        ? ((member as unknown as { positions: Array<{ slug: string }> }).positions[0] ?? null)
        : ((member as unknown as { positions: { slug: string } | null }).positions);
      const targetSlug = (posEmbed as { slug?: string } | null)?.slug ?? null;
      const allowed = new Set(assignableTargetSlugs(auth.positionSlug));
      const okBranch = auth.branchId == null || (member.branch_id ?? null) === auth.branchId;
      if (!targetSlug || !allowed.has(targetSlug) || !okBranch) {
        return apiForbidden();
      }
    }
  }

  // Validate branch_id belongs to tenant if provided
  if (body.branch_id !== undefined && body.branch_id !== null) {
    const { data: branchCheck } = await supabase
      .from("branches")
      .select("id")
      .eq("tenant_id", auth.tenantId)
      .eq("id", body.branch_id)
      .single();
    if (!branchCheck) {
      return apiValidationError({ branch_id: ["Branch not found in this tenant"] });
    }
    // §4.2: branch manager may only route leads to their own branch
    if (isTeamScoped && body.branch_id !== auth.branchId) {
      return apiForbidden();
    }
  }

  // Validate list_id: feature gate, resolve, check access, require archive_reason
  let targetList: { id: string; slug: string; name: string; is_archive: boolean; access: unknown; pipeline_id: string | null; sort_order: number } | null = null;
  if (body.list_id !== undefined && body.list_id !== null) {
    if (!getFeatureAccess(auth.industryId, FEATURES.LEAD_LISTS)) {
      return apiForbidden();
    }
    const { data: listCheck } = await supabase
      .from("lead_lists")
      .select("id, slug, name, is_archive, access, pipeline_id, sort_order")
      .eq("tenant_id", auth.tenantId)
      .eq("id", body.list_id)
      .maybeSingle();
    if (!listCheck) {
      return apiValidationError({ list_id: ["List not found in this tenant"] });
    }
    // Branch managers (isTeamScoped) can move leads to any stage in their branch
    // per the assignment chain rules — skip position-based list access check for them.
    const accessible = isTeamScoped || canAccessList(
      auth.permissions,
      listCheck.access as { mode: string; positionIds?: string[] },
      auth.positionId,
      listCheck.id,
    );
    if (!accessible) return apiForbidden();
    if (listCheck.is_archive && !body.archive_reason) {
      return apiValidationError({ archive_reason: ["Archive reason is required when moving to an archive list"] });
    }
    targetList = listCheck;
    // A Stage an admin created from Add/Edit stages has no pipeline (statuses) yet — build it now so the move works.
    if (!targetList.pipeline_id) {
      targetList.pipeline_id = await ensureListPipeline(supabase, auth.tenantId, targetList);
    }
  }

  // Validate stage_id belongs to the target list's pipeline (e.g. Archive restore,
  // where the caller picks an explicit landing stage instead of the auto-picked default).
  let targetStage: { id: string; slug: string } | null = null;
  if (body.stage_id !== undefined) {
    if (!targetList?.pipeline_id) {
      return apiValidationError({ stage_id: ["stage_id requires list_id to resolve to a pipeline"] });
    }
    const { data: stageCheck } = await supabase
      .from("pipeline_stages")
      .select("id, slug")
      .eq("tenant_id", auth.tenantId)
      .eq("id", body.stage_id)
      .eq("pipeline_id", targetList.pipeline_id)
      .maybeSingle();
    if (!stageCheck) {
      return apiValidationError({ stage_id: ["Invalid stage_id. Stage does not belong to this list's pipeline."] });
    }
    targetStage = stageCheck;
  }

  // Verify all leads exist and belong to tenant (exclude converted leads from bulk operations)
  const { data: existingLeads, error: fetchError } = await supabase
    .from("leads")
    .select("id, assigned_to, branch_id, list_id, pipeline_id, stage_id, status, tags")
    .eq("tenant_id", auth.tenantId)
    .is("deleted_at", null)
    .is("converted_at", null)
    .in("id", body.ids);

  if (fetchError) {
    log.error({ err: fetchError }, "Failed to fetch leads for bulk update");
    return apiServiceUnavailable("Failed to verify leads");
  }

  const existingMap = new Map(
    (existingLeads ?? []).map((l) => [l.id, { assigned_to: l.assigned_to, branch_id: l.branch_id, list_id: l.list_id as string | null, pipeline_id: l.pipeline_id as string | null, stage_id: l.stage_id as string | null, status: (l as { status: string | null }).status ?? null }])
  );
  const notFoundIds = body.ids.filter((id) => !existingMap.has(id));

  if (notFoundIds.length > 0) {
    log.info({ notFoundIds }, "Some leads not found for bulk update");
  }

  // §4.2: branch manager can only update leads already in their branch, or leads
  // currently assigned to one of their own branch's team members (mirrors the
  // single-lead requireLeadAccess/§4.2 rule — a stale/missing branch_id on the
  // lead shouldn't lock its own branch manager out of it).
  let idsToUpdate = body.ids.filter((id) => existingMap.has(id));
  if (isTeamScoped) {
    // Narrow for the type checker; the §4.1 guard above already guarantees this for team-scoped callers.
    const managerBranchId = auth.branchId;
    if (!managerBranchId) return apiForbidden();
    // Leads another branch SHARED IN to this manager's branch (lead_branches rows) are theirs to act
    // on too — the single-lead check has always counted them; without this, a receiving branch's
    // bulk assign silently dropped them ("No valid leads found to update"). ≤100 ids, URL-safe.
    const { data: sharedRows } = await supabase
      .from("lead_branches")
      .select("lead_id")
      .eq("tenant_id", auth.tenantId)
      .eq("branch_id", managerBranchId)
      .in("lead_id", idsToUpdate);
    const heldViaSharing = new Set((sharedRows ?? []).map((r: { lead_id: string }) => r.lead_id));
    idsToUpdate = idsToUpdate.filter((id) => {
      const lead = existingMap.get(id);
      return !!lead && isLeadInManagerBranch(lead, heldViaSharing.has(id), managerBranchId, auth.branchMemberIds);
    });
  }

  if (idsToUpdate.length === 0) {
    return apiValidationError({ ids: ["No valid leads found to update"] });
  }

  // EDGEX-127 bulk Add tag. Runs AFTER the same tenant + role + branch narrowing above (idsToUpdate), so a
  // branch manager can never tag a lead outside their branch and a foreign-tenant id is "not found". Each
  // lead's tags differ, so this is a per-lead union write, not the single bulk payload below. It touches only
  // `tags` + `updated_at`: tagging is not "activity" and must not reshuffle the Last-activity sort.
  if (addTags) {
    const tagsById = new Map((existingLeads ?? []).map((l) => [l.id, ((l as { tags?: string[] | null }).tags ?? []) as string[]]));
    const writes = idsToUpdate.map((id) => ({ id, old: tagsById.get(id) ?? [], next: unionTags(tagsById.get(id), addTags!) }));
    const changed = writes.filter((w) => w.next.length !== w.old.length);
    const failedIds: string[] = [];
    await Promise.all(
      changed.map(async (w) => {
        const { error: tagError } = await supabase
          .from("leads")
          .update({ tags: w.next, updated_at: new Date().toISOString() })
          .eq("tenant_id", auth.tenantId)
          .eq("id", w.id);
        if (tagError) {
          log.error({ err: tagError, leadId: w.id }, "Failed to add tags to lead");
          failedIds.push(w.id);
        }
      }),
    );
    clearTagsCacheForTenant(auth.tenantId);
    const failedSet = new Set(failedIds);
    Promise.all(
      changed
        .filter((w) => !failedSet.has(w.id))
        .map((w) =>
          createAuditLog({
            tenantId: auth.tenantId,
            userId: auth.userId,
            action: "lead.updated",
            entityType: "lead",
            entityId: w.id,
            changes: { tags: { old: w.old, new: w.next } },
            ipAddress: ip,
            userAgent,
            requestId,
          }),
        ),
    );
    log.info({ count: idsToUpdate.length, changed: changed.length, failed: failedIds.length, tags: addTags }, "Bulk added tags");
    return apiSuccess({
      updated: idsToUpdate.length - failedIds.length,
      ids: idsToUpdate.filter((id) => !failedSet.has(id)),
      failed: failedIds.length,
      add_tags: addTags,
      notFound: notFoundIds,
    });
  }

  // The leads' current Stages, fetched once: move rule, gates and audit names.
  const sourceLists = new Map<string, { name: string; sort_order: number; is_archive: boolean; is_staging: boolean | null }>();
  if (body.list_id !== undefined) {
    const sourceListIds = [...new Set(
      idsToUpdate.map((id) => existingMap.get(id)?.list_id).filter((v): v is string => !!v),
    )];
    if (sourceListIds.length > 0) {
      const { data, error } = await supabase
        .from("lead_lists")
        .select("id, name, sort_order, is_archive, is_staging")
        .eq("tenant_id", auth.tenantId)
        .in("id", sourceListIds);
      // Without these a backward auto-move looks allowed: stop before writing anything.
      if (error) {
        log.error({ err: error }, "Failed to fetch source lists for bulk update");
        return apiServiceUnavailable("Failed to update leads");
      }
      for (const l of data ?? []) sourceLists.set(l.id, l);
    }
  }

  // EDGEX-310: a lead that isn't really moving keeps its status; it only gets the other requested fields.
  const stays = (leadId: string) => {
    const lead = existingMap.get(leadId)!;
    return !!targetList && staysInStage(lead, targetList, {
      explicitStage: !!targetStage,
      autoFrom: body.list_auto ? sourceLists.get(lead.list_id ?? "") : null,
    });
  };
  const stayingIds = idsToUpdate.filter(stays);
  const movingIds = idsToUpdate.filter((id) => !stays(id));

  // Prospect-qualification gate (bulk backstop): reject the move if any target lead's
  // academics don't qualify. Returns failing_ids so the caller (funnel-kanban drags one
  // card at a time) can react — e.g. open the fill-in modal for that lead.
  if (
    movingIds.length > 0 &&
    targetList?.slug === "prospects" &&
    auth.industryId === "education_consultancy" &&
    !canBypassProspectQualification(auth.permissions.baseTier, auth.positionSlug)
  ) {
    const { data: academicRows } = await supabase
      .from("leads")
      .select("id, see_gpa, see_institution, see_passed_year, plus_two_gpa, plus_two_institution, plus_two_passed_year, bachelor_gpa, bachelor_institution, bachelor_passed_year, masters_gpa, masters_institution, masters_passed_year, ielts_score, pte_score, toefl_score, sat_score, gre_gmat_score")
      .eq("tenant_id", auth.tenantId)
      .in("id", movingIds);
    // Backward moves (revert) skip the gate per lead — the lead already passed Prospects.
    // Backward = the lead's current stage is non-archive with a higher sort_order than the target.
    // Archive and staging sources are never "backward" — staging lists are pre-Prospect.
    const sourceSort = (listId: string) => {
      const l = sourceLists.get(listId);
      return l && !l.is_archive && !l.is_staging ? l.sort_order : undefined;
    };
    const isBackward = (leadId: string) => {
      const from = existingMap.get(leadId)?.list_id;
      const fromSort = from ? sourceSort(from) : undefined;
      return fromSort !== undefined && targetList!.sort_order < fromSort;
    };
    const failingIds = (academicRows ?? [])
      .filter((row) => !hasProspectQualification(row as Record<string, unknown>))
      .map((row) => (row as { id: string }).id)
      .filter((id) => !isBackward(id));
    if (failingIds.length > 0) {
      return apiValidationError({
        academic: ["Add the student's highest qualification (%/GPA) before moving to Prospects."],
        academic_failed_ids: failingIds,
      });
    }
  }

  // Applications gate (bulk backstop, client request 2026-11-01): every lead entering the
  // Applications stage needs fee entered + basic info + consent signed. No bypass for anyone.
  // Backward moves and leads already in Applications are skipped. Returns failing_ids so the
  // caller can show which leads are blocked.
  if (targetList?.slug === "applications" && applicationsGateApplies(auth.industryId)) {
    const entersApplications = (leadId: string) => {
      const from = existingMap.get(leadId)?.list_id;
      if (from === targetList!.id) return false;
      const source = from ? sourceLists.get(from) : undefined;
      const fromSort = source && !source.is_archive && !source.is_staging ? source.sort_order : undefined;
      return !(fromSort !== undefined && targetList!.sort_order < fromSort);
    };
    const gateFailing: string[] = [];
    const gateMissing = new Set<string>();
    for (const leadId of movingIds.filter(entersApplications)) {
      const readiness = await checkApplicationsReadiness(supabase, auth.tenantId, leadId);
      if (!readiness.ready) {
        gateFailing.push(leadId);
        readiness.missing.forEach((m) => gateMissing.add(m));
      }
    }
    if (gateFailing.length > 0) {
      return apiValidationError({
        applications: [applicationsGateMessage([...gateMissing])],
        applications_missing: [...gateMissing],
        applications_failed_ids: gateFailing,
      });
    }
  }

  // Build bulk update payload
  const now = new Date().toISOString();
  const bulkUpdatePayload: Record<string, unknown> = {
    updated_at: now,
    last_activity_at: now,
  };
  if (body.assigned_to !== undefined) bulkUpdatePayload.assigned_to = body.assigned_to ?? null;
  if (body.branch_id !== undefined) bulkUpdatePayload.branch_id = body.branch_id ?? null;
  const movePayload: Record<string, unknown> = { ...bulkUpdatePayload };
  if (body.list_id !== undefined && movingIds.length > 0) {
    movePayload.list_id = body.list_id ?? null;
    movePayload.stage_changed_at = now;
    if (targetList) {
      movePayload.lead_type = targetList.slug === "prospects" ? "prospect" : "lead";
      if (body.archive_reason) movePayload.archive_reason = body.archive_reason;
      // Archive snapshot: who/when are common to the batch; the per-lead stage(list)
      // + status snapshot is written in a follow-up loop below. Clear on un-archive.
      if (targetList.is_archive) {
        movePayload.archived_by = auth.userId;
        movePayload.archived_at = new Date().toISOString();
      } else {
        movePayload.archived_by = null;
        movePayload.archived_at = null;
        movePayload.archived_from_list_id = null;
        movePayload.archived_from_status = null;
      }
      // Sync pipeline + landing stage so stage updates work after the move.
      // An explicit, validated stage_id (e.g. Archive restore) wins; otherwise fall
      // back to the shared helper: default-flagged stage if present, else first by
      // position — a pipeline with no is_default stage (e.g. Prospects) must
      // still land on a real stage, or the lead's Status renders blank.
      if (targetList.pipeline_id) {
        const landing = targetStage ?? (await getPipelineLandingStage(supabase, targetList.pipeline_id));
        if (landing) {
          movePayload.pipeline_id = targetList.pipeline_id;
          movePayload.stage_id = landing.id;
          movePayload.status = landing.slug;
        }
      }
    }
  }

  // Leads sitting in the default ("Global") branch become the assignee's branch leads when assigned
  // to someone in a branch (each lead's current branch differs, so this can't ride the single bulk
  // payload). Skipped when the caller set branch_id itself. Done BEFORE the assignment so a failure
  // here aborts with nothing assigned (the caller just retries) instead of leaving leads assigned but
  // still sitting in Global. `movedBranch` feeds the origin-row sync below.
  const movedBranch = new Map<string, string>();
  if (body.assigned_to && body.branch_id === undefined) {
    const target = await assignmentBranchTarget(supabase, auth.tenantId, body.assigned_to);
    if (target) {
      for (const lid of idsToUpdate) {
        if (branchMoveOnAssignment(existingMap.get(lid)?.branch_id, target)) movedBranch.set(lid, target.toBranchId);
      }
      if (movedBranch.size > 0) {
        const { error: moveError } = await supabase
          .from("leads")
          .update({ branch_id: target.toBranchId })
          .eq("tenant_id", auth.tenantId)
          .in("id", [...movedBranch.keys()]);
        if (moveError) {
          log.error({ err: moveError }, "Failed to move assigned leads to the assignee's branch");
          return apiServiceUnavailable("Failed to update leads");
        }
      }
    }
  }

  // Staying leads first: if the move below then fails, nothing has moved and a retry redoes it in full.
  for (const [ids, payload] of [[stayingIds, bulkUpdatePayload], [movingIds, movePayload]] as const) {
    if (ids.length === 0) continue;
    const { error: updateError } = await supabase
      .from("leads")
      .update(payload)
      .eq("tenant_id", auth.tenantId)
      .in("id", ids);

    if (updateError) {
      log.error({ err: updateError }, "Failed to bulk update leads");
      return apiServiceUnavailable("Failed to update leads");
    }
  }

  // Per-lead archive snapshot: each lead's prior list (stage) + status differ, so they
  // can't ride the single bulk payload. Written after the move using the pre-move values.
  if (targetList?.is_archive) {
    await Promise.all(
      movingIds.map((id) => {
        const prev = existingMap.get(id);
        return supabase
          .from("leads")
          .update({
            archived_from_list_id: prev?.list_id ?? null,
            archived_from_status: prev?.status ?? null,
          })
          .eq("tenant_id", auth.tenantId)
          .eq("id", id);
      }),
    );
  }

  // Assign display IDs to education leads moving out of staging (best-effort).
  if (body.list_id !== undefined && body.list_id !== null && movingIds.length > 0) {
    try {
      await assignDisplayIds({
        supabase,
        tenantId: auth.tenantId,
        industryId: auth.industryId,
        destinationListId: body.list_id,
        leadIds: movingIds,
      });
    } catch (err) {
      log.error({ err }, "assignDisplayIds failed");
    }
  }

  // Stage auto-enroll: group the moved leads by the stage they came from and hand each group over (best-effort; the work
  // itself runs in the background, so a big bulk move returns immediately).
  if (body.list_id !== undefined) {
    const toListId = body.list_id ?? null;
    const byFrom = new Map<string | null, string[]>();
    for (const id of movingIds) {
      const from = existingMap.get(id)?.list_id ?? null;
      if (from === toListId) continue;
      byFrom.set(from, [...(byFrom.get(from) ?? []), id]);
    }
    for (const [fromListId, leadIds] of byFrom) {
      await onLeadsEnteredStageSafe({ tenantId: auth.tenantId, leadIds, fromListId, toListId });
    }
  }

  log.info(
    { count: idsToUpdate.length, ids: idsToUpdate, assigned_to: body.assigned_to },
    "Bulk updated leads"
  );

  // Record the new assignee as a collaborator on every updated lead (engaged-user visibility).
  if (body.assigned_to) {
    try {
      await addLeadCollaborators(supabase, auth.tenantId, idsToUpdate, body.assigned_to);
    } catch (err) {
      log.error({ err }, "addLeadCollaborators on bulk assign failed");
    }
  }

  // Smart assignment (shadow mode): remember whether a human agreed with its pick for each lead that really changed hands.
  if (body.assigned_to) {
    for (const id of idsToUpdate) {
      if ((existingMap.get(id)?.assigned_to as string | null | undefined) !== body.assigned_to) {
        void recordHumanAssignment({ tenantId: auth.tenantId, leadId: id, assignedTo: body.assigned_to, actorId: auth.userId });
      }
    }
  }

  // Previous assignees also retain lifecycle visibility after a bulk handoff.
  // Each lead's prior assignee differs, so group by prev-user and add per group.
  // Mirrors single-lead PATCH behavior (leads/[id]/route.ts).
  if (body.assigned_to !== undefined) {
    const prevByUser = new Map<string, string[]>();
    for (const id of idsToUpdate) {
      const prev = existingMap.get(id)?.assigned_to as string | null | undefined;
      if (prev && prev !== body.assigned_to) {
        const arr = prevByUser.get(prev) ?? [];
        arr.push(id);
        prevByUser.set(prev, arr);
      }
    }
    if (prevByUser.size > 0) {
      try {
        await Promise.all(
          [...prevByUser.entries()].map(([userId, leadIds]) =>
            addLeadCollaborators(supabase, auth.tenantId, leadIds, userId),
          ),
        );
      } catch (err) {
        log.error({ err }, "addLeadCollaborators (prev assignees) on bulk handoff failed");
      }
    }
  }

  // Keep lead_branches origin rows in sync for each updated lead
  if (body.branch_id !== undefined || body.assigned_to !== undefined) {
    await Promise.all(
      idsToUpdate.map((lid) => {
        const existing = existingMap.get(lid);
        const newBranchId =
          body.branch_id !== undefined ? (body.branch_id ?? null) : (movedBranch.get(lid) ?? existing?.branch_id ?? null);
        const newAssignedTo = body.assigned_to !== undefined ? (body.assigned_to ?? null) : (existing?.assigned_to ?? null);
        return syncOriginMembership(supabase, auth.tenantId, lid, newBranchId, newAssignedTo);
      })
    );
  }

  // Mirror the new assignee onto every non-origin pool row so the cross-branch pool
  // (unassignedCrossBranchLeadIds) never treats an assigned lead as unclaimed.
  if (body.assigned_to !== undefined) {
    await supabase.from("lead_branches")
      .update({ assigned_to: body.assigned_to ?? null })
      .eq("tenant_id", auth.tenantId)
      .in("lead_id", idsToUpdate)
      .eq("is_origin", false);
  }

  const moved = new Set(movingIds);

  // Create audit logs and events for each updated lead (fire-and-forget)
  Promise.all(
    idsToUpdate.flatMap((id) => {
      const prev = existingMap.get(id);
      const ops: Promise<unknown>[] = [];

      const changes: Record<string, { old: unknown; new: unknown }> = {};
      if (body.assigned_to !== undefined) {
        changes.assigned_to = { old: prev?.assigned_to ?? null, new: body.assigned_to ?? null };
      }
      if (body.branch_id !== undefined) {
        changes.branch_id = { old: prev?.branch_id ?? null, new: body.branch_id ?? null };
      }
      if (body.list_id !== undefined && moved.has(id)) {
        // Not under `status`: the timeline would read "Stage changed to" instead of "Moved to".
        if (movePayload.status !== undefined && movePayload.status !== prev?.status) {
          changes.status_on_move = { old: prev?.status ?? null, new: movePayload.status };
        }
        const oldListId = prev?.list_id ?? null;
        const newListId = body.list_id ?? null;
        if (oldListId !== newListId) {
          // Human-readable names for the activity timeline
          const oldListName = oldListId ? (sourceLists.get(oldListId)?.name ?? null) : null;
          const newListName = targetList?.name ?? null;
          changes.list = { old: oldListName, new: newListName };
          // Who holds the lead after this move (the new assignee if this request sets one, else the current one) —
          // lets System Activity show it even when the assignee didn't change.
          changes.holder = holderChange(body.assigned_to !== undefined ? body.assigned_to : prev?.assigned_to);
          changes.list_ids = listIdsChange(oldListId, newListId);
          changes.via = { old: null, new: BULK_VIA };
          if (body.archive_reason) {
            changes.archive_reason = { old: null, new: body.archive_reason };
          }
          ops.push(emitEvent({
            tenantId: auth.tenantId,
            type: body.graduate ? "lead.graduated" : "lead.list_changed",
            entityType: "lead",
            entityId: id,
            payload: {
              old_list_id: oldListId,
              new_list_id: newListId,
              archive_reason: body.archive_reason ?? null,
            },
            requestId,
          }));
        }
      }

      if (Object.keys(changes).length > 0) {
        ops.push(createAuditLog({
          tenantId: auth.tenantId,
          userId: auth.userId,
          action: body.graduate && moved.has(id) ? "lead.graduated" : "lead.updated",
          entityType: "lead",
          entityId: id,
          changes,
          ipAddress: ip,
          userAgent,
          requestId,
        }));
      }

      // Only emit assign/unassign events when assignment is being changed
      if (body.assigned_to !== undefined) {
        ops.push(emitEvent({
          tenantId: auth.tenantId,
          type: body.assigned_to ? "lead.assigned" : "lead.unassigned",
          entityType: "lead",
          entityId: id,
          payload: {
            assigned_to: body.assigned_to ?? null,
            ...(body.branch_id !== undefined && { branch_id: body.branch_id ?? null }),
          },
          requestId,
        }));
      }

      return ops;
    })
  );

  const bulkNotifications = [];

  // Notify new assignee (single notification for bulk, self-suppressed)
  if (body.assigned_to) {
    bulkNotifications.push({
      tenantId: auth.tenantId,
      userId: body.assigned_to,
      type: NotificationTypes.LEAD_ASSIGNED,
      title: `${idsToUpdate.length} leads assigned to you`,
      message: `You have been assigned ${idsToUpdate.length} new lead${idsToUpdate.length !== 1 ? "s" : ""}`,
      link: "/leads",
    });

    // Send bulk assignment email (fire and forget)
    (async () => {
      try {
        const { data: assignee } = await supabase.auth.admin.getUserById(body.assigned_to as string);
        const { data: tenant } = await supabase
          .from("tenants")
          .select("name, primary_color")
          .eq("id", auth.tenantId)
          .single();

        if (assignee?.user?.email && tenant) {
          sendBulkAssignedEmail({
            to: assignee.user.email,
            assignerEmail: auth.email || "admin",
            tenantName: tenant.name,
            leadCount: idsToUpdate.length,
            primaryColor: tenant.primary_color || undefined,
          }).catch((err) => {
            log.error({ err }, "Failed to send bulk assigned email");
          });
        }
      } catch (err) {
        log.error({ err }, "Error fetching data for bulk assigned email");
      }
    })();
  }

  // Notify previous assignees who lost their leads (group by previous assignee, self-suppressed)
  const previousAssignees = new Map<string, number>();
  if (body.assigned_to !== undefined) {
    for (const id of idsToUpdate) {
      const prevAssignee = existingMap.get(id)?.assigned_to;
      if (prevAssignee && prevAssignee !== body.assigned_to) {
        previousAssignees.set(prevAssignee, (previousAssignees.get(prevAssignee) || 0) + 1);
      }
    }
  }

  for (const [prevUserId, count] of previousAssignees) {
    bulkNotifications.push({
      tenantId: auth.tenantId,
      userId: prevUserId,
      type: NotificationTypes.LEAD_UNASSIGNED,
      title: `${count} lead${count !== 1 ? "s" : ""} reassigned`,
      message: `${count} lead${count !== 1 ? "s have" : " has"} been reassigned to someone else`,
      link: "/leads",
    });
  }

  createNotificationsExcept(auth.userId, bulkNotifications);

  return apiSuccess({
    updated: idsToUpdate.length,
    ids: idsToUpdate,
    ...(body.assigned_to !== undefined && { assigned_to: body.assigned_to ?? null }),
    ...(body.branch_id !== undefined && { branch_id: body.branch_id ?? null }),
    ...(body.list_id !== undefined && { list_id: body.list_id ?? null }),
    notFound: notFoundIds,
  });
}

export async function DELETE(request: NextRequest) {
  const requestId = crypto.randomUUID();
  const ip = getClientIp(request);
  const userAgent = request.headers.get("user-agent") || null;
  const log = createRequestLogger({
    requestId,
    method: "DELETE",
    path: "/api/v1/leads/bulk",
    ip,
  });

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!requireAdmin(auth)) return apiForbidden();

  let body: { ids?: string[] };
  try {
    body = await request.json();
  } catch {
    return apiValidationError({ body: ["Invalid JSON body"] });
  }

  if (!body.ids || !Array.isArray(body.ids) || body.ids.length === 0) {
    return apiValidationError({ ids: ["Must provide an array of lead IDs"] });
  }

  if (body.ids.length > 100) {
    return apiValidationError({ ids: ["Cannot delete more than 100 leads at once"] });
  }

  // Validate all IDs are valid UUIDs
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const invalidIds = body.ids.filter((id) => !uuidRegex.test(id));
  if (invalidIds.length > 0) {
    return apiValidationError({ ids: ["Invalid UUID format in IDs"] });
  }

  const supabase = await createServiceClient();

  // Verify all leads exist and belong to tenant (exclude converted leads from bulk operations)
  const { data: existingLeads, error: fetchError } = await supabase
    .from("leads")
    .select("id")
    .eq("tenant_id", auth.tenantId)
    .is("deleted_at", null)
    .is("converted_at", null)
    .in("id", body.ids);

  if (fetchError) {
    log.error({ err: fetchError }, "Failed to fetch leads for bulk delete");
    return apiServiceUnavailable("Failed to verify leads");
  }

  const existingIds = new Set(existingLeads?.map((l) => l.id) || []);
  const notFoundIds = body.ids.filter((id) => !existingIds.has(id));

  if (notFoundIds.length > 0) {
    log.info({ notFoundIds }, "Some leads not found for bulk delete");
  }

  // Only delete leads that exist
  const idsToDelete = body.ids.filter((id) => existingIds.has(id));

  if (idsToDelete.length === 0) {
    return apiValidationError({ ids: ["No valid leads found to delete"] });
  }

  // Soft delete all leads
  const { error: deleteError } = await supabase
    .from("leads")
    .update({ deleted_at: new Date().toISOString() })
    .eq("tenant_id", auth.tenantId)
    .in("id", idsToDelete);

  if (deleteError) {
    log.error({ err: deleteError }, "Failed to bulk soft delete leads");
    return apiServiceUnavailable("Failed to delete leads");
  }

  log.info({ count: idsToDelete.length, ids: idsToDelete }, "Bulk soft deleted leads");

  // Create audit logs and events for each deleted lead
  Promise.all(
    idsToDelete.flatMap((id) => [
      createAuditLog({
        tenantId: auth.tenantId,
        userId: auth.userId,
        action: "lead.deleted",
        entityType: "lead",
        entityId: id,
        ipAddress: ip,
        userAgent,
        requestId,
      }),
      emitEvent({
        tenantId: auth.tenantId,
        type: "lead.deleted",
        entityType: "lead",
        entityId: id,
        requestId,
      }),
    ])
  );

  return apiSuccess({
    deleted: idsToDelete.length,
    ids: idsToDelete,
    notFound: notFoundIds,
  });
}
