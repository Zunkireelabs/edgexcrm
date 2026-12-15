// PATCH / DELETE /api/v1/inbox/quick-replies/[id] — owner/admin only. Another tenant's id is a 404, never a leak.

import { NextRequest } from "next/server";
import { authenticateRequest, requireAdmin } from "@/lib/api/auth";
import { apiSuccess, apiUnauthorized, apiForbidden, apiNotFound, apiError, apiValidationError } from "@/lib/api/response";
import { scopedClient } from "@/lib/supabase/scoped";
import { createAuditLog } from "@/lib/api/audit";
import { validateQuickReply } from "@/lib/inbox/quick-reply-validation";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Props {
  params: Promise<{ id: string }>;
}

export async function PATCH(request: NextRequest, { params }: Props) {
  const { id } = await params;
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!requireAdmin(auth)) return apiForbidden();
  if (!UUID_RE.test(id)) return apiError("INVALID_ID", "Invalid id", 400);

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return apiError("INVALID_JSON", "Request body must be valid JSON", 400);
  }
  const { errors, values } = validateQuickReply(body ?? {}, true);
  if (Object.keys(errors).length > 0) return apiValidationError(errors);
  if (Object.keys(values).length === 0) return apiValidationError({ title: ["Nothing to update"] });

  const db = await scopedClient(auth);
  // Read the row first (this tenant only) so the audit log can say what really changed, and a missing/foreign id is a 404.
  const { data: before, error: readErr } = await db.from("inbox_quick_replies").select("id, title, body").eq("id", id).maybeSingle();
  if (readErr) return apiError("DB_ERROR", "Failed to update quick reply", 500);
  if (!before) return apiNotFound("Quick reply");
  const old = before as unknown as { title: string; body: string };

  const { data, error } = await db.from("inbox_quick_replies").update(values).eq("id", id).select("id, title, body");
  if (error) return apiError("DB_ERROR", "Failed to update quick reply", 500);
  if (!data || data.length === 0) return apiNotFound("Quick reply");

  await createAuditLog({
    tenantId: auth.tenantId,
    userId: auth.userId,
    action: "inbox_quick_reply.updated",
    entityType: "inbox_quick_reply",
    entityId: id,
    changes: Object.fromEntries(
      Object.entries(values)
        .filter(([k, v]) => old[k as "title" | "body"] !== v)
        .map(([k, v]) => [k, { old: old[k as "title" | "body"], new: v }])
    ),
    requestId: crypto.randomUUID(),
  });
  return apiSuccess(data[0]);
}

export async function DELETE(_request: NextRequest, { params }: Props) {
  const { id } = await params;
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!requireAdmin(auth)) return apiForbidden();
  if (!UUID_RE.test(id)) return apiError("INVALID_ID", "Invalid id", 400);

  const db = await scopedClient(auth);
  const { data, error } = await db.from("inbox_quick_replies").delete().eq("id", id).select("id, title");
  if (error) return apiError("DB_ERROR", "Failed to delete quick reply", 500);
  if (!data || data.length === 0) return apiNotFound("Quick reply");

  await createAuditLog({
    tenantId: auth.tenantId,
    userId: auth.userId,
    action: "inbox_quick_reply.deleted",
    entityType: "inbox_quick_reply",
    entityId: id,
    changes: { title: { old: (data[0] as { title?: string }).title ?? null, new: null } },
    requestId: crypto.randomUUID(),
  });
  return apiSuccess({ id });
}
