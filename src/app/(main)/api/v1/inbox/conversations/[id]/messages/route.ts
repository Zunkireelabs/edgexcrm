// GET  /api/v1/inbox/conversations/[id]/messages  — the NEWEST `limit` messages (default 50, max 200),
//      returned oldest→newest. `?before=<ISO>` pages back; it is inclusive (rows sent in one transaction
//      share a created_at, a strict `<` would skip some at a page edge) and the client drops repeats by id.
// POST /api/v1/inbox/conversations/[id]/messages  — human composer send
//      body: { content: string, approve_draft_id?: string, retry_message_id?: string }

import { NextRequest, after } from "next/server";
import { authenticateRequest, type AuthContext } from "@/lib/api/auth";
import {
  apiUnauthorized,
  apiForbidden,
  apiNotFound,
  apiSuccess,
  apiError,
} from "@/lib/api/response";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { sendMessage, RetryNotAllowedError, type OutboundAttachmentInput } from "@/lib/inbox/send-message";
import { getAdapter } from "@/lib/inbox/adapters";
import type { InboxChannel } from "@/lib/inbox/adapters/types";
import { decryptToken } from "@/lib/inbox/crypto";
import { logger } from "@/lib/logger";
import { formatDateTime } from "@/lib/date";
import { resolveTenantTz } from "@/lib/filters/tenant-tz";
import { canAccessConversationLead, type InboxScopeClients } from "@/lib/inbox/scope";
import { replyLock } from "@/lib/inbox/claim";

function mediaTypeFor(mimeType: string): OutboundAttachmentInput["type"] {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("audio/")) return "audio";
  if (mimeType.startsWith("video/")) return "video";
  return "document";
}

async function checkConversationAccess(
  clients: InboxScopeClients,
  auth: AuthContext,
  conversationId: string
): Promise<{ ok: true; conv: { id: string; tenant_id: string; provider: string | null; assignee_type: string | null; assigned_to_user_id: string | null } } | { ok: false; response: ReturnType<typeof apiForbidden> }> {
  const { data: conv } = await clients.service
    .from("conversations")
    .select("id, tenant_id, lead_id, provider, assignee_type, assigned_to_user_id")
    .eq("id", conversationId)
    .eq("tenant_id", auth.tenantId)
    .maybeSingle();

  if (!conv) return { ok: false, response: apiNotFound("Conversation") as ReturnType<typeof apiForbidden> };

  const canAccess = await canAccessConversationLead(
    clients,
    auth,
    (conv as { lead_id: string | null }).lead_id,
    (conv as { provider: string | null }).provider
  );
  if (!canAccess) return { ok: false, response: apiForbidden() };

  return { ok: true, conv: conv as { id: string; tenant_id: string; provider: string | null; assignee_type: string | null; assigned_to_user_id: string | null } };
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();

  const { id } = await params;
  const supabase = await createServiceClient();
  const userClient = await createClient();

  const access = await checkConversationAccess({ user: userClient, service: supabase }, auth, id);
  if (!access.ok) return access.response;

  const { searchParams } = new URL(request.url);
  const limit = Math.min(parseInt(searchParams.get("limit") ?? "50"), 200);
  const before = searchParams.get("before"); // cursor: ISO timestamp

  let query = supabase
    .from("messages")
    .select("*")
    .eq("conversation_id", id)
    .eq("tenant_id", auth.tenantId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit);

  if (before) {
    query = query.lte("created_at", before);
  }

  const { data: newestFirst, error } = await query;
  const data = newestFirst ? [...newestFirst].reverse() : newestFirst;
  if (error) return apiSuccess([]);

  // Reset unread count when messages are fetched. Only a real reset (there was something unread) returns a row.
  const { data: wasUnread } = await supabase
    .from("conversations")
    .update({ unread_count: 0 })
    .eq("id", id)
    .eq("tenant_id", auth.tenantId)
    .gt("unread_count", 0)
    .select("id");

  // WhatsApp: tell the student their latest message was read (blue ticks), once per batch of unread messages,
  // never on the 12 s background refreshes. After the response, best-effort.
  if (access.conv.provider === "whatsapp" && (wasUnread?.length ?? 0) > 0) {
    const tenantId = auth.tenantId;
    after(async () => {
      try {
        await markLatestInboundRead(supabase, tenantId, id);
      } catch (err) {
        logger.warn({ err, conversationId: id }, "inbox: mark-read failed");
      }
    });
  }

  return apiSuccess(data ?? []);
}

async function markLatestInboundRead(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  tenantId: string,
  conversationId: string
) {
  const { data: latest } = await supabase
    .from("messages")
    .select("provider_message_id, channel_id")
    .eq("conversation_id", conversationId)
    .eq("tenant_id", tenantId)
    .eq("direction", "inbound")
    .not("provider_message_id", "is", null)
    .gte("created_at", new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString())
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  const msg = latest as { provider_message_id: string; channel_id: string } | null;
  if (!msg) return;

  const { data: ch } = await supabase
    .from("inbox_channels")
    .select("id, tenant_id, provider, external_account_id, display_name, status, access_token, webhook_verify_token_hash, meta")
    .eq("id", msg.channel_id)
    .eq("tenant_id", tenantId)
    .maybeSingle();
  const channel = ch as InboxChannel | null;
  if (!channel?.access_token) return;

  const adapter = getAdapter("whatsapp");
  await adapter.markRead?.({ ...channel, access_token: decryptToken(channel.access_token) }, msg.provider_message_id);
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();

  const { id } = await params;
  const supabase = await createServiceClient();
  const userClient = await createClient();

  const access = await checkConversationAccess({ user: userClient, service: supabase }, auth, id);
  if (!access.ok) return access.response;

  // Website chats: only the person who accepted the chat may reply (other channels are unchanged).
  const locked = await replyLock(supabase, access.conv, auth.userId);
  if (locked) return locked;

  const contentType = request.headers.get("content-type") ?? "";
  let content: string | undefined;
  let approveDraftId: string | undefined;
  let retryMessageId: string | undefined;
  let attachment: OutboundAttachmentInput | undefined;

  // A file picked in the composer arrives as multipart/form-data (D4); the plain-text
  // send path is unchanged JSON. At most ONE file per send — matches the composer's
  // one-attachment-per-message UX; sending several files is several sends.
  if (contentType.includes("multipart/form-data")) {
    const form = await request.formData().catch(() => null);
    if (!form) return apiError("VALIDATION_ERROR", "invalid multipart body", 422);
    content = (form.get("content") as string | null)?.trim() ?? undefined;
    const file = form.get("file");
    if (file instanceof File) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      attachment = {
        bytes,
        filename: file.name || null,
        mimeType: file.type || "application/octet-stream",
        type: mediaTypeFor(file.type),
      };
    }
  } else {
    const body = await request.json().catch(() => ({})) as { content?: string; approve_draft_id?: string; retry_message_id?: string };
    content = body.content?.trim();
    approveDraftId = body.approve_draft_id;
    retryMessageId = typeof body.retry_message_id === "string" ? body.retry_message_id : undefined;
  }

  if (!content && !approveDraftId && !attachment && !retryMessageId) {
    return apiError("VALIDATION_ERROR", "content, approve_draft_id, or a file is required", 422);
  }

  // If approving a draft, fetch its content
  let messageContent = content ?? "";
  if (approveDraftId && !content) {
    const { data: draft } = await supabase
      .from("messages")
      .select("content_text")
      .eq("id", approveDraftId)
      .eq("tenant_id", auth.tenantId)
      .eq("status", "draft")
      .maybeSingle();
    if (!draft) return apiNotFound("Draft message");
    messageContent = (draft as { content_text: string | null }).content_text ?? "";
  }

  let result;
  try {
    result = await sendMessage({
      tenantId: auth.tenantId,
      conversationId: id,
      content: messageContent,
      author: { type: "human_agent", userId: auth.userId },
      fromDraftMessageId: approveDraftId,
      attachment,
      retryMessageId,
    });
  } catch (err) {
    // Not a failed, retryable message of this chat (or another tenant's id, or a second click): nothing was sent.
    if (err instanceof RetryNotAllowedError) return apiError("RETRY_NOT_ALLOWED", err.message, 409);
    throw err;
  }

  if (result.error === "OUTSIDE_SESSION_WINDOW") {
    let closed = "";
    if (result.windowClosedAt) {
      // In the team's own time zone (the server runs in UTC).
      const { data: tenant } = await supabase.from("tenants").select("timezone").eq("id", auth.tenantId).maybeSingle();
      closed = ` on ${formatDateTime(result.windowClosedAt, resolveTenantTz((tenant as { timezone?: string } | null)?.timezone))}`;
    }
    return apiError(
      "OUTSIDE_SESSION_WINDOW",
      `The 24-hour reply window closed${closed}. WhatsApp only allows an approved template now.`,
      422
    );
  }
  if (result.status === "failed") {
    return apiError("SEND_FAILED", result.error ?? "Message not sent", 502, {
      messageId: result.messageId,
      retryable: result.retryable ?? false,
    });
  }

  return apiSuccess(result);
}
