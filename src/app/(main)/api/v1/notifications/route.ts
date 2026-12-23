import { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/api/auth";
import { scopedClient } from "@/lib/supabase/scoped";
import {
  apiSuccess,
  apiUnauthorized,
  apiServiceUnavailable,
} from "@/lib/api/response";
import { createRequestLogger } from "@/lib/logger";
import { canSeeNav } from "@/lib/api/permissions";
import { maskAlerts } from "@/lib/inbox/contact-privacy";
import { categoryOrFilter, isNotificationCategory } from "@/lib/notification-categories";

/**
 * GET /api/v1/notifications
 * List notifications for the current user
 */
export async function GET(request: NextRequest) {
  const requestId = crypto.randomUUID();
  const log = createRequestLogger({
    requestId,
    method: "GET",
    path: "/api/v1/notifications",
  });

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();

  const { searchParams } = new URL(request.url);
  const limit = Math.min(parseInt(searchParams.get("limit") || "20"), 50);
  const offset = parseInt(searchParams.get("offset") || "0");
  const unreadOnly = searchParams.get("unread") === "true";
  const categoryParam = searchParams.get("category");
  const category = isNotificationCategory(categoryParam) ? categoryParam : null;

  // Migrated to scopedClient — tenant_id filter auto-injected.
  const db = await scopedClient(auth);

  let query = db
    .from("notifications")
    .select("*")
    .eq("user_id", auth.userId)
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);

  // EDGEX-306: old inbox alerts carry message text. Filtered in the query so paging stays right; nothing is deleted.
  const hideInbox = !canSeeNav(auth.permissions, "/inbox");
  if (hideInbox) query = query.not("type", "like", "inbox.%");

  if (unreadOnly) {
    query = query.is("read_at", null);
  }

  // Optional type filter for the /notifications chips. Unknown values are ignored, never forwarded.
  if (category) {
    query = query.or(categoryOrFilter(category));
  }

  const { data, error } = await query;

  if (error) {
    log.error({ err: error }, "Failed to fetch notifications");
    return apiServiceUnavailable("Failed to fetch notifications");
  }

  // Unread count via scopedClient's select(columns, options) overload —
  // tenant_id filter is still auto-applied.
  let countQuery = db
    .from("notifications")
    .select("*", { count: "exact", head: true })
    .eq("user_id", auth.userId)
    .is("read_at", null);
  if (hideInbox) countQuery = countQuery.not("type", "like", "inbox.%");
  const { count: unreadCount } = await countQuery;

  return apiSuccess({
    notifications: await maskAlerts(db.raw(), auth.tenantId, (data ?? []) as unknown as { type: string; title: string; message: string }[]),
    unread_count: unreadCount || 0,
  });
}
