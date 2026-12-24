import { maskTaskLeadNames } from "@/lib/inbox/contact-privacy";
import { NextRequest } from "next/server";
import { authenticateRequest, requireAdmin } from "@/lib/api/auth";
import {
  apiSuccess,
  apiUnauthorized,
  apiForbidden,
  apiNotFound,
  apiError,
  apiValidationError,
} from "@/lib/api/response";
import { validate, maxLength, optionalMaxLength, isIn } from "@/lib/api/validation";
import { createRequestLogger } from "@/lib/logger";
import { scopedClient } from "@/lib/supabase/scoped";
import { createAuditLog, emitEvent } from "@/lib/api/audit";
import { NotificationTypes, createNotificationsExcept } from "@/lib/notifications";
import { notifyTaskAssigned, notifyTaskCompleted } from "@/lib/tasks/dispatch-notify";

const TASK_STATUSES = ["todo", "in_progress", "done"];
const TASK_PRIORITIES = ["low", "normal", "high", "urgent"];
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type TaskOwner = {
  id: string;
  title: string;
  status: string;
  assignee_id: string | null;
  assigned_by_id: string | null;
  lead_id: string | null;
  deal_id: string | null;
  project_id: string | null;
};

interface Props {
  params: Promise<{ id: string }>;
}

/**
 * Round 2 slice A (docs/IT-AGENCY-ROUND2-TASK-OBJECT-BRIEF.md §2) — TaskDetail
 * needs a universal, ungated read for a task by id, since a personal
 * (project-less) task can belong to any industry and GET /api/v1/tasks/[id]
 * 403s outside it_agency (FEATURES.ACCOUNTS). Viewable by any tenant member,
 * not just the owner — matches GET /api/v1/tasks/[id]'s own no-ownership-
 * restriction and the brief's "read-only controls, not editors that 403".
 */
export async function GET(_request: NextRequest, { params }: Props) {
  const { id } = await params;
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();

  const db = await scopedClient(auth);
  const { data: task, error } = await db
    .from("tasks")
    .select("*, projects(id, name), leads(id, first_name, last_name), deals(id, name)")
    .eq("id", id)
    .maybeSingle();

  if (error) return apiError("DB_ERROR", "Failed to fetch task", 500);
  if (!task) return apiNotFound("Task");
  const [shown] = await maskTaskLeadNames(db.raw, auth.tenantId, [task as unknown as Record<string, unknown>]);
  return apiSuccess(shown);
}

export async function PATCH(request: NextRequest, { params }: Props) {
  const { id } = await params;
  const requestId = crypto.randomUUID();
  const log = createRequestLogger({ requestId, method: "PATCH", path: `/api/v1/my-tasks/${id}` });

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return apiError("INVALID_JSON", "Request body must be valid JSON", 400);
  }

  const validationErrors: Record<string, string[]> = {};

  const { valid, errors } = validate(body, {
    title: [maxLength(255)],
    description: [optionalMaxLength(2000)],
    status: [isIn(TASK_STATUSES)],
    priority: [isIn(TASK_PRIORITIES)],
  });
  Object.assign(validationErrors, errors);

  if (body.due_date !== undefined && body.due_date !== null) {
    if (typeof body.due_date !== "string" || !ISO_DATE_RE.test(body.due_date)) {
      validationErrors.due_date = ["Must be a valid ISO date YYYY-MM-DD or null"];
    }
  }

  if (body.assignee_id !== undefined && body.assignee_id !== null) {
    if (typeof body.assignee_id !== "string" || !UUID_RE.test(body.assignee_id)) {
      validationErrors.assignee_id = ["Must be a valid UUID or null"];
    }
  }

  if (!valid || Object.keys(validationErrors).length > 0) {
    return apiValidationError(validationErrors);
  }

  const db = await scopedClient(auth);

  // scopedClient drops column inference — cast at call site per scoped.ts comment.
  const fetchResult = await db
    .from("tasks")
    .select("id, title, status, assignee_id, assigned_by_id, lead_id, deal_id, project_id")
    .eq("id", id)
    .maybeSingle();
  const existing = fetchResult.data as TaskOwner | null;

  if (!existing) return apiNotFound("Task");

  const isOwner = existing.assignee_id === auth.userId || existing.assigned_by_id === auth.userId;
  if (!isOwner && !requireAdmin(auth)) return apiForbidden();

  let newAssigneeId: string | null = null;
  if (body.assignee_id !== undefined) {
    newAssigneeId = body.assignee_id ? String(body.assignee_id) : null;
    if (newAssigneeId && newAssigneeId !== existing.assignee_id) {
      const { data: member } = await db
        .from("tenant_users")
        .select("user_id")
        .eq("user_id", newAssigneeId)
        .maybeSingle();
      if (!member) {
        return apiValidationError({ assignee_id: ["Not a member of this tenant"] });
      }
    }
  }

  const patch: Record<string, unknown> = {};
  if (body.title !== undefined) patch.title = String(body.title).trim();
  if (body.description !== undefined)
    patch.description = body.description ? String(body.description).trim() : null;
  if (body.status !== undefined) patch.status = String(body.status);
  if (body.priority !== undefined) patch.priority = String(body.priority);
  if ("due_date" in body) patch.due_date = body.due_date ? String(body.due_date) : null;

  const reassigning = body.assignee_id !== undefined && newAssigneeId !== existing.assignee_id;
  if (reassigning) {
    patch.assignee_id = newAssigneeId;
    patch.assigned_by_id = newAssigneeId && newAssigneeId !== auth.userId ? auth.userId : null;
  }

  const { data: updated, error } = await db
    .from("tasks")
    .update(patch)
    .eq("id", id)
    .select()
    .single();

  if (error) {
    log.error({ error }, "Failed to update task");
    return apiError("DB_ERROR", "Failed to update task", 500);
  }

  await createAuditLog({
    tenantId: auth.tenantId,
    userId: auth.userId,
    action: "task.updated",
    entityType: "task",
    entityId: id,
    changes: { patch: { old: existing, new: patch } },
    requestId,
  });

  const notifyCtx = {
    db,
    log,
    tenantId: auth.tenantId,
    actorUserId: auth.userId,
    actorEmail: auth.email ?? null,
    industryId: auth.industryId,
  };

  if (reassigning && newAssigneeId && newAssigneeId !== auth.userId) {
    // Round 2 slice A: link straight at the task, not the lead/deal/home
    // fallback — see the dispatch-notify.ts comment on notifyTaskCompleted.
    const link = `/tasks/${id}`;
    createNotificationsExcept(auth.userId, [
      {
        tenantId: auth.tenantId,
        userId: newAssigneeId,
        type: NotificationTypes.TASK_ASSIGNED,
        title: "New task assigned",
        message: existing.title,
        link,
      },
    ]);
    notifyTaskAssigned(notifyCtx, { taskId: id, taskTitle: existing.title, assigneeUserId: newAssigneeId, taskPath: link });
  }

  // Slice A: task completed → notify + email whoever assigned it (dispatch loop).
  if (patch.status === "done" && existing.status !== "done" && existing.assigned_by_id) {
    notifyTaskCompleted(notifyCtx, {
      taskId: id,
      taskTitle: String(patch.title ?? existing.title),
      assignedById: existing.assigned_by_id,
      projectId: existing.project_id,
    });
  }

  log.info({ taskId: id }, "Personal task updated");
  return apiSuccess(updated);
}

export async function DELETE(_request: NextRequest, { params }: Props) {
  const { id } = await params;
  const requestId = crypto.randomUUID();
  const log = createRequestLogger({ requestId, method: "DELETE", path: `/api/v1/my-tasks/${id}` });

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();

  const db = await scopedClient(auth);

  // scopedClient drops column inference — cast at call site per scoped.ts comment.
  const fetchResult = await db
    .from("tasks")
    .select("id, assignee_id, assigned_by_id")
    .eq("id", id)
    .maybeSingle();
  const existing = fetchResult.data as TaskOwner | null;

  if (!existing) return apiNotFound("Task");
  const isOwner = existing.assignee_id === auth.userId || existing.assigned_by_id === auth.userId;
  if (!isOwner && !requireAdmin(auth)) return apiForbidden();

  const { error } = await db.from("tasks").delete().eq("id", id);
  if (error) {
    log.error({ error }, "Failed to delete task");
    return apiError("DB_ERROR", "Failed to delete task", 500);
  }

  await Promise.all([
    createAuditLog({
      tenantId: auth.tenantId,
      userId: auth.userId,
      action: "task.deleted",
      entityType: "task",
      entityId: id,
      requestId,
    }),
    emitEvent({
      tenantId: auth.tenantId,
      type: "task.deleted",
      entityType: "task",
      entityId: id,
      requestId,
    }),
  ]);

  log.info({ taskId: id }, "Personal task deleted");
  return apiSuccess({ id });
}
