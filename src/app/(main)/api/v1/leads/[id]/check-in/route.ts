import { NextRequest } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { getPipelineLandingStage } from "@/lib/leads/pipeline-stage";
import { authenticateRequest, resolvePositionSlug } from "@/lib/api/auth";
import { logger } from "@/lib/logger";
import {
  apiSuccess,
  apiUnauthorized,
  apiForbidden,
  apiNotFound,
  apiServiceUnavailable,
  apiValidationError,
} from "@/lib/api/response";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { hasProspectQualification, canBypassProspectQualification } from "@/lib/leads/prospect-qualification";
import { assignmentBranchTarget, branchMoveOnAssignment } from "@/lib/leads/branch-resolution";
import { syncOriginMembership } from "@/lib/leads/branch-membership";
import { addLeadCollaborator } from "@/lib/leads/collaborators";
import { isFrontDesk } from "@/industries/_shared/features/check-in/front-desk";
import { checkInAssigneeRefusal } from "@/lib/leads/check-in-assignee";
import { canViewLead, type ViewableLead } from "@/lib/ai/tools/universal/lib/lead-visibility";
import { scopedClient } from "@/lib/supabase/scoped";
import { createAuditLog } from "@/lib/api/audit";
import { touchLeadUpdatedAt } from "@/lib/leads/touch-updated-at";
import { holderChange, listIdsChange } from "@/lib/leads/stage-move-audit";
import { onLeadsEnteredStageSafe } from "@/industries/_shared/features/outreach/lib/stage-auto-enroll";

interface RouteContext {
  params: Promise<{ id: string }>;
}

// POST /api/v1/leads/:id/check-in — log a check-in visit note
export async function POST(request: NextRequest, context: RouteContext) {
  const { id } = await context.params;

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!getFeatureAccess(auth.industryId, FEATURES.CHECK_IN)) return apiForbidden();

  const supabase = await createServiceClient();

  // Verify lead exists and belongs to tenant.
  const { data: lead } = await supabase
    .from("leads")
    .select("id, list_id, pipeline_id, branch_id, assigned_to, tags, archived_at, deleted_at, see_gpa, see_institution, see_passed_year, plus_two_gpa, plus_two_institution, plus_two_passed_year, bachelor_gpa, bachelor_institution, bachelor_passed_year, masters_gpa, masters_institution, masters_passed_year, ielts_score, pte_score, toefl_score, sat_score, gre_gmat_score")
    .eq("id", id)
    .eq("tenant_id", auth.tenantId)
    .is("deleted_at", null)
    .single();

  if (!lead) return apiNotFound("Lead");

  // EDGEX-307: front desk may record a visit for anyone; others only for a lead they can open.
  const frontDesk = isFrontDesk(auth.permissions.baseTier, auth.positionSlug);
  if (!frontDesk && !(await canViewLead(await scopedClient(auth), auth, lead as ViewableLead))) return apiNotFound("Lead");

  let reason = "";
  let meetWithId: string | null = null;
  let assignToId: string | null = null;
  let moveToStage: "qualified" | "prospects" | null = null;
  try {
    const body = await request.json();
    reason = (body.reason as string) || "";
    // Per-visit "meet with" person, stored on THIS check-in note — distinct from
    // lead.assigned_to (the counselor). Optional.
    meetWithId = (body.meet_with_id as string) || null;
    // Explicit front-desk triage (education only): owning counselor + optional stage move.
    assignToId = (body.assign_to_id as string) || null;
    const mv = body.move_to_stage as string | undefined;
    moveToStage = mv === "qualified" || mv === "prospects" ? mv : null;
  } catch {
    // No body is fine
  }
  // The check-in page sends the current holder back: that is "keep", not a choice.
  if (assignToId === lead.assigned_to) assignToId = null;

  const isEducation = auth.industryId === "education_consultancy";

  // Current stage slug (source of truth for triage decisions).
  let currentSlug: string | null = null;
  if (lead.list_id) {
    const { data: cur } = await supabase
      .from("lead_lists")
      .select("slug")
      .eq("id", lead.list_id)
      .maybeSingle();
    currentSlug = cur?.slug ?? null;
  }

  // An explicit triage decision is present when the front desk asked to move the lead,
  // OR the lead is already in Qualified (where a blank picker means "assign the checker").
  const explicitTriage =
    isEducation && (moveToStage !== null || currentSlug === "qualified");

  // A new counselor is checked BEFORE the note is saved, so a refused request saves nothing.
  if (assignToId && (explicitTriage || (!lead.assigned_to && !frontDesk))) {
    const refusal = await checkInAssigneeRefusal(supabase, auth, {
      lead,
      assigneeId: assignToId,
      stageSlug: moveToStage ?? currentSlug,
    });
    if (refusal) return refusal.status === 403 ? apiForbidden() : apiValidationError({ assign_to_id: [refusal.message] });
  }

  const now = new Date();
  const dateStr = now.toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  const timeStr = now.toLocaleTimeString("en-US", {
    hour: "2-digit",
    minute: "2-digit",
  });

  const content = reason
    ? `[CHECK-IN] Visited on ${dateStr} at ${timeStr} — ${reason}`
    : `[CHECK-IN] Visited on ${dateStr} at ${timeStr}`;

  const { data: checkInNote, error } = await supabase
    .from("lead_notes")
    .insert({
      lead_id: id,
      user_id: auth.userId,
      user_email: auth.email || "unknown",
      content,
      meet_with_id: meetWithId,
    })
    .select("id")
    .single();

  if (error) {
    return apiServiceUnavailable("Failed to log check-in");
  }

  // Surface this note in the lead's Activity tab — same audit action createLeadNote()
  // fires, so ActivityTab renders it consistently regardless of which path wrote the note.
  await createAuditLog({
    tenantId: auth.tenantId,
    userId: auth.userId,
    action: "lead.note_added",
    entityType: "lead",
    entityId: id,
    changes: { note_id: { old: null, new: checkInNote?.id ?? null } },
  });

  // Keep "Updated At" reflecting real activity — the triage/auto-promote
  // branches below already touch it via their own leads.update() calls, so
  // this only matters for the (common) case where neither branch fires.
  await touchLeadUpdatedAt(supabase, auth.tenantId, id);

  let newAssigned: string | null = null;
  if (explicitTriage) {
    try {
      const targetSlug = moveToStage; // null = stay in current (qualified in-place)

      // Assignment rule:
      //   qualified target/in-place → picked, else keep existing, else the checker (front desk only).
      //   prospects target          → picked, else keep existing (no checker fallback).
      const effectiveTargetIsQualified =
        targetSlug === "qualified" || (targetSlug === null && currentSlug === "qualified");
      if (assignToId) {
        newAssigned = assignToId;
      } else if (lead.assigned_to) {
        newAssigned = lead.assigned_to; // never overwrite an existing owner with blank
      } else {
        newAssigned = effectiveTargetIsQualified && frontDesk ? auth.userId : null;
      }

      const updatePayload: Record<string, unknown> = {
        updated_at: new Date().toISOString(),
      };
      if (newAssigned !== lead.assigned_to) {
        updatePayload.assigned_to = newAssigned;
        // A Global lead becomes the assignee's branch lead (same rule as apply-lead-patch).
        if (newAssigned) {
          const moveTo = branchMoveOnAssignment(
            lead.branch_id,
            await assignmentBranchTarget(supabase, auth.tenantId, newAssigned),
          );
          if (moveTo) updatePayload.branch_id = moveTo;
        }
      }

      let targetListName: string | null = null;
      if (targetSlug) {
        const { data: target } = await supabase
          .from("lead_lists")
          .select("id, name, pipeline_id")
          .eq("tenant_id", auth.tenantId)
          .eq("slug", targetSlug)
          .maybeSingle();
        if (target) {
          updatePayload.list_id = target.id;
          updatePayload.stage_changed_at = new Date().toISOString();
          targetListName = target.name;
          if (targetSlug === "prospects") updatePayload.lead_type = "prospect";
          if (target.pipeline_id) {
            const landing = await getPipelineLandingStage(supabase, target.pipeline_id);
            if (landing) {
              updatePayload.pipeline_id = target.pipeline_id;
              updatePayload.stage_id = landing.id;
              updatePayload.status = landing.slug;
            }
          }
          // Un-archive (mirror the auto-promotion path).
          if (lead.archived_at) {
            updatePayload.archived_at = null;
            updatePayload.archived_by = null;
            updatePayload.archived_from_list_id = null;
            updatePayload.archived_from_status = null;
          }
        }
      }

      // Only write if something actually changed beyond updated_at.
      if (Object.keys(updatePayload).length > 1) {
        const { error: triageError } = await supabase
          .from("leads")
          .update(updatePayload)
          .eq("id", id)
          .eq("tenant_id", auth.tenantId);
        if (triageError) {
          logger.error({ err: triageError, leadId: id }, "Failed to apply check-in triage");
        } else {
          if (updatePayload.assigned_to !== undefined || updatePayload.branch_id !== undefined) {
            await syncOriginMembership(
              supabase,
              auth.tenantId,
              id,
              (updatePayload.branch_id as string | undefined) ?? lead.branch_id ?? null,
              (updatePayload.assigned_to as string | null | undefined) ?? lead.assigned_to ?? null,
            );
          }
          // Stage auto-enroll: the front desk moved the lead into a stage (best-effort, never fails the check-in).
          if (updatePayload.list_id !== undefined && updatePayload.list_id !== (lead.list_id ?? null)) {
            await onLeadsEnteredStageSafe({
              tenantId: auth.tenantId,
              leadIds: [id],
              fromListId: lead.list_id ?? null,
              toListId: updatePayload.list_id as string,
            });
          }
          // Surface the triage move/assign in System Activity — was previously silent
          // (only the check-in note itself was audited), so a stage/status change from
          // check-in triage never showed up in the lead's activity timeline.
          const triageChanges: Record<string, { old: unknown; new: unknown }> = {};
          if (updatePayload.list_id !== undefined) {
            triageChanges.list = { old: currentSlug, new: targetListName ?? updatePayload.list_id };
          }
          if (updatePayload.assigned_to !== undefined) {
            triageChanges.assigned_to = { old: lead.assigned_to, new: updatePayload.assigned_to };
          }
          if (Object.keys(triageChanges).length > 0) {
            await createAuditLog({
              tenantId: auth.tenantId,
              userId: auth.userId,
              action: "lead.updated",
              entityType: "lead",
              entityId: id,
              changes: triageChanges,
            });
          }
        }
      }
    } catch (triageErr) {
      logger.error({ err: triageErr, leadId: id }, "Unexpected error applying check-in triage");
    }

    // Collaborator parity with applyLeadPatch (deferred in the design spec, now enabled):
    // the checker retains lifecycle visibility of a lead they walked in, and the assigned
    // counselor keeps view access across any future reassign. Best-effort — a failure here
    // must never fail the check-in (the note + assignment already succeeded). Idempotent upsert.
    try {
      await addLeadCollaborator(supabase, auth.tenantId, id, auth.userId);
      if (newAssigned) {
        await addLeadCollaborator(supabase, auth.tenantId, id, newAssigned);
      }
    } catch (collabErr) {
      logger.error({ err: collabErr, leadId: id }, "Failed to sync check-in collaborators");
    }

    return apiSuccess({ checked_in: true, lead_id: id });
  }

  // Auto-promotion (education_consultancy, student check-ins only) — forward-only:
  //   1) Counselor assigned  → Prospects (any performer), subject to the academic gate.
  //   2) No counselor + an elevated performer (lead-exec/admin/owner) → Qualified,
  //      self-assigning the lead-exec as interim counselor if still unassigned.
  // A lead already at/past its target stage (slug-based, not sort_order) is left alone.
  // Non-student / non-education / no-counselor-with-non-elevated-performer → no move.
  // Best-effort: a failure here must not fail the check-in itself (note already logged).
  let assignedIsCounselor = false;
  if (lead.assigned_to) {
    const assignedPositionSlug = await resolvePositionSlug(supabase, auth.tenantId, lead.assigned_to);
    assignedIsCounselor = assignedPositionSlug === "counselor";
  }

  const isStudent = ((lead.tags as string[] | null) ?? []).includes("student");
  const performerElevated =
    auth.positionSlug === "lead-executive" ||
    auth.permissions.baseTier === "admin" ||
    auth.permissions.baseTier === "owner";

  try {
    if (isEducation && isStudent && !lead.deleted_at) {
      const ADVANCED = new Set(["qualified", "prospects", "applications"]);

      let currentList: { slug: string | null; is_archive: boolean | null } | null = null;
      if (lead.list_id) {
        const { data } = await supabase
          .from("lead_lists")
          .select("slug, is_archive")
          .eq("id", lead.list_id)
          .maybeSingle();
        currentList = data;
      }
      const currentSlug = currentList?.slug ?? null;

      let targetSlug: string | null = null;
      const extraPayload: Record<string, unknown> = {};

      // 1) COUNSELOR ASSIGNED → Prospects (any performer)
      if (assignedIsCounselor) {
        // Academic hard-block: UNCHANGED wording/condition.
        if (
          !hasProspectQualification(lead as Record<string, unknown>) &&
          !canBypassProspectQualification(auth.permissions.baseTier, auth.positionSlug)
        ) {
          return apiValidationError({
            academic: ["Add the student's highest qualification (%/GPA) before moving to Prospects."],
          });
        }
        if (!["prospects", "applications"].includes(currentSlug ?? "")) {
          targetSlug = "prospects";
          extraPayload.lead_type = "prospect";
        }
      }
      // 2) NO COUNSELOR + elevated performer → Qualified
      else if (performerElevated) {
        if (!ADVANCED.has(currentSlug ?? "")) {
          targetSlug = "qualified";
          if (lead.assigned_to == null && auth.positionSlug === "lead-executive") {
            extraPayload.assigned_to = auth.userId;
          }
        }
      }

      if (targetSlug) {
        const { data: target } = await supabase
          .from("lead_lists")
          .select("id, name, pipeline_id")
          .eq("tenant_id", auth.tenantId)
          .eq("slug", targetSlug)
          .maybeSingle();

        if (target) {
          const promotePayload: Record<string, unknown> = {
            list_id: target.id,
            updated_at: new Date().toISOString(),
            stage_changed_at: new Date().toISOString(),
            ...extraPayload,
          };
          if (typeof extraPayload.assigned_to === "string") {
            const moveTo = branchMoveOnAssignment(
              lead.branch_id,
              await assignmentBranchTarget(supabase, auth.tenantId, extraPayload.assigned_to),
            );
            if (moveTo) promotePayload.branch_id = moveTo;
          }

          if (target.pipeline_id) {
            const landing = await getPipelineLandingStage(supabase, target.pipeline_id);
            if (landing) {
              promotePayload.pipeline_id = target.pipeline_id;
              promotePayload.stage_id = landing.id;
              promotePayload.status = landing.slug;
            }
          }

          // Un-archive: mirror leads/[id]/route.ts ~L658-663.
          if (lead.archived_at) {
            promotePayload.archived_at = null;
            promotePayload.archived_by = null;
            promotePayload.archived_from_list_id = null;
            promotePayload.archived_from_status = null;
          }

          const { error: promoteError } = await supabase
            .from("leads")
            .update(promotePayload)
            .eq("id", id)
            .eq("tenant_id", auth.tenantId);
          if (promoteError) {
            logger.error({ err: promoteError, leadId: id }, "Failed to auto-promote lead on check-in");
          } else {
            if (promotePayload.assigned_to !== undefined || promotePayload.branch_id !== undefined) {
              await syncOriginMembership(
                supabase,
                auth.tenantId,
                id,
                (promotePayload.branch_id as string | undefined) ?? lead.branch_id ?? null,
                (promotePayload.assigned_to as string | null | undefined) ?? lead.assigned_to ?? null,
              );
            }
            await onLeadsEnteredStageSafe({
              tenantId: auth.tenantId,
              leadIds: [id],
              fromListId: (lead as { list_id?: string | null }).list_id ?? null,
              toListId: target.id,
            });
            // Same gap as the triage block above — auto-promote was silent in System Activity.
            const promoteChanges: Record<string, { old: unknown; new: unknown }> = {
              list: { old: currentSlug, new: target.name },
            };
            if (typeof promotePayload.assigned_to !== "undefined") {
              promoteChanges.assigned_to = { old: lead.assigned_to, new: promotePayload.assigned_to };
            }
            promoteChanges.list_ids = listIdsChange((lead as { list_id?: string | null }).list_id ?? null, target.id);
            // Who holds the lead after the move, so System Activity can show it even when it didn't change.
            promoteChanges.holder = holderChange(
              typeof promotePayload.assigned_to !== "undefined"
                ? (promotePayload.assigned_to as string | null)
                : (lead.assigned_to as string | null | undefined),
            );
            await createAuditLog({
              tenantId: auth.tenantId,
              userId: auth.userId,
              action: "lead.updated",
              entityType: "lead",
              entityId: id,
              changes: promoteChanges,
            });
          }
        }
      }
    }
  } catch (promoteErr) {
    logger.error({ err: promoteErr, leadId: id }, "Unexpected error auto-promoting lead on check-in");
  }

  return apiSuccess({ checked_in: true, lead_id: id });
}
