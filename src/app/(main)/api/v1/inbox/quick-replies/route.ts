// GET  /api/v1/inbox/quick-replies — saved answers, by title. Anyone who can open the Inbox.
// POST /api/v1/inbox/quick-replies — add one. Owner/admin only.

import { NextRequest } from "next/server";
import { authenticateRequest, requireAdmin } from "@/lib/api/auth";
import { canSeeNav } from "@/lib/api/permissions";
import { apiSuccess, apiUnauthorized, apiForbidden, apiError, apiValidationError } from "@/lib/api/response";
import { scopedClient } from "@/lib/supabase/scoped";
import { createAuditLog } from "@/lib/api/audit";
import { validateQuickReply } from "@/lib/inbox/quick-reply-validation";

export async function GET() {
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!canSeeNav(auth.permissions, "/inbox")) return apiForbidden();

  const db = await scopedClient(auth);
  const { data, error } = await db.from("inbox_quick_replies").select("id, title, body").order("title", { ascending: true });
  if (error) return apiError("DB_ERROR", "Failed to load quick replies", 500);
  return apiSuccess(data ?? []);
}

export async function POST(request: NextRequest) {
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!requireAdmin(auth)) return apiForbidden();

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return apiError("INVALID_JSON", "Request body must be valid JSON", 400);
  }
  const { errors, values } = validateQuickReply(body ?? {});
  if (Object.keys(errors).length > 0) return apiValidationError(errors);

  const db = await scopedClient(auth);
  const { data, error } = await db
    .from("inbox_quick_replies")
    .insert({ ...values, created_by: auth.userId })
    .select("id, title, body")
    .single();
  if (error || !data) return apiError("DB_ERROR", "Failed to save quick reply", 500);

  await createAuditLog({
    tenantId: auth.tenantId,
    userId: auth.userId,
    action: "inbox_quick_reply.created",
    entityType: "inbox_quick_reply",
    entityId: (data as { id: string }).id,
    changes: Object.fromEntries(Object.entries(values).map(([k, v]) => [k, { old: null, new: v }])),
    requestId: crypto.randomUUID(),
  });
  return apiSuccess(data, 201);
}
