// GET  /api/v1/inbox/conversations/[id]/messages  — the NEWEST `limit` messages (default 50, max 200),
//      returned oldest→newest. `?before=<ISO>` pages back; it is inclusive (rows sent in one transaction
//      share a created_at, a strict `<` would skip some at a page edge) and the client drops repeats by id.
// POST /api/v1/inbox/conversations/[id]/messages  — human composer send
//      body: { content: string, approve_draft_id?: string, retry_message_id?: string }
//         or { template: { name, language, header?: string[], body?: string[] } } (WhatsApp; re-checked against Meta here)

import { NextRequest, after } from "next/server";
import { authenticateRequest } from "@/lib/api/auth";
import {
  apiUnauthorized,
  apiNotFound,
  apiSuccess,
  apiError,
} from "@/lib/api/response";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { sendMessage, RetryNotAllowedError, type OutboundAttachmentInput } from "@/lib/inbox/send-message";
import { CONTACT_OPTED_OUT, OPT_OUT_CHECK_FAILED } from "@/lib/inbox/opt-out";
import { HIDDEN_VALUE, HIDDEN_VALUE_MESSAGE } from "@/lib/inbox/hidden-values";
import { getAdapter } from "@/lib/inbox/adapters";
import type { InboxChannel } from "@/lib/inbox/adapters/types";
import { decryptToken } from "@/lib/inbox/crypto";
import { logger } from "@/lib/logger";
import { formatDateTime } from "@/lib/date";
import { resolveTenantTz } from "@/lib/filters/tenant-tz";
import { checkConversationAccess } from "@/lib/inbox/conversation-access";
import { loadConversationTemplates } from "@/lib/inbox/whatsapp-templates-server";
import { validateParams, renderText, buildTemplateContent } from "@/lib/inbox/whatsapp-templates";
import type { TemplateContent } from "@/lib/inbox/adapters/types";
import { replyLock } from "@/lib/inbox/claim";
import { ownerOf } from "@/lib/inbox/claim-rules";
import { allWhatsappVisible, loadChatPrivacy, messageHiding } from "@/lib/inbox/contact-privacy";
import { maskAll } from "@/lib/inbox/hidden-values";
import { MESSAGE_COLUMNS, toClientMessage, toClientSendResult } from "@/lib/inbox/message-shape";

function mediaTypeFor(mimeType: string): OutboundAttachmentInput["type"] {
  if (mimeType.startsWith("image/")) return "image";
  if (mimeType.startsWith("audio/")) return "audio";
  if (mimeType.startsWith("video/")) return "video";
  return "document";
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
    .select(MESSAGE_COLUMNS)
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

  // EDGEX-308: while every Inbox user may read these chats, reading must not look like answering. Only the person
  // handling one clears its unread count and sends the blue ticks, owners and admins included.
  const readersOnly =
    access.conv.provider === "whatsapp" && access.conv.accept_required && (await allWhatsappVisible(supabase, auth.tenantId));

  // Reset unread count when messages are fetched. Only a real reset (there was something unread) returns a row.
  let reset = supabase
    .from("conversations")
    .update({ unread_count: 0 })
    .eq("id", id)
    .eq("tenant_id", auth.tenantId)
    .gt("unread_count", 0);
  // In the update itself, so a hand-over at this moment can't clear the new handler's count.
  if (readersOnly) reset = reset.eq("assignee_type", "human").eq("assigned_to_user_id", auth.userId);
  const { data: wasUnread } = !readersOnly || ownerOf(access.conv) === auth.userId ? await reset.select("id") : { data: null };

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

  const hide = await messageHiding(supabase, auth, id, access.conv, data ?? []);
  return apiSuccess((data ?? []).map((row) => toClientMessage(row, access.conv.provider, hide)));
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
  let templatePick: unknown;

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
    const body = await request.json().catch(() => ({})) as { content?: string; approve_draft_id?: string; retry_message_id?: string; template?: unknown };
    content = body.content?.trim();
    templatePick = body.template;
    approveDraftId = body.approve_draft_id;
    retryMessageId = typeof body.retry_message_id === "string" ? body.retry_message_id : undefined;
  }

  // A template: never trust the client's copy. Find it again in Meta's approved list, then check its blanks.
  let template: TemplateContent | undefined;
  if (templatePick !== undefined) {
    if (content || approveDraftId || attachment || retryMessageId) {
      return apiError("VALIDATION_ERROR", "Send a template on its own, without text, a draft, a retry or a file.", 422);
    }
    const pick = templatePick as { name?: unknown; language?: unknown; header?: unknown; body?: unknown } | null;
    const strings = (v: unknown) => (v === undefined ? [] : Array.isArray(v) && v.every((x) => typeof x === "string") ? (v as string[]) : null);
    const header = strings(pick?.header);
    const bodyParams = strings(pick?.body);
    if (typeof pick?.name !== "string" || typeof pick?.language !== "string" || !header || !bodyParams) {
      return apiError("TEMPLATE_INVALID", "Pick a template to send.", 422);
    }
    const loaded = await loadConversationTemplates(supabase, auth.tenantId, access.conv);
    if (!loaded.ok) return loaded.response;
    const t = loaded.templates.find((x) => x.name === pick.name && x.language === pick.language);
    if (!t) return apiError("TEMPLATE_INVALID", "This template isn't approved, or can't be sent from EdgeX.", 422);
    const params = { header, body: bodyParams };
    const invalid = validateParams(t, params);
    if (invalid) return apiError("TEMPLATE_INVALID", invalid, 422);
    content = renderText(t, params);
    template = buildTemplateContent(t, params);
  }

  if (!content && !approveDraftId && !attachment && !retryMessageId) {
    return apiError("VALIDATION_ERROR", "content, approve_draft_id, or a file is required", 422);
  }

  // If approving a draft, fetch its content
  let messageContent = content ?? "";
  if (approveDraftId) {
    const { data: draft } = await supabase
      .from("messages")
      .select("content_text")
      .eq("id", approveDraftId)
      .eq("tenant_id", auth.tenantId)
      .eq("conversation_id", id)
      .eq("status", "draft")
      .maybeSingle();
    if (!draft) return apiNotFound("Draft message");
    if (!content) messageContent = (draft as { content_text: string | null }).content_text ?? "";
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
      template,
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
  if (result.error === HIDDEN_VALUE) return apiError(HIDDEN_VALUE, HIDDEN_VALUE_MESSAGE, 422);
  if (result.error === CONTACT_OPTED_OUT) {
    return apiError(CONTACT_OPTED_OUT, "This person typed STOP, so marketing templates can't be sent to them. You can still write to them yourself.", 422);
  }
  if (result.error === OPT_OUT_CHECK_FAILED) {
    return apiError(OPT_OUT_CHECK_FAILED, "We couldn't check if this person typed STOP, so nothing was sent. Please try again.", 503);
  }
  // WhatsApp's own wording can hold the student's number.
  const hideError = !!result.error && !(await loadChatPrivacy(supabase, auth, access.conv)).fullDetails;
  if (result.status === "failed") {
    const reason = result.error ?? "Message not sent";
    return apiError("SEND_FAILED", hideError ? maskAll(reason) : reason, 502, {
      messageId: result.messageId,
      retryable: result.retryable ?? false,
    });
  }

  return apiSuccess(toClientSendResult(result, hideError));
}
