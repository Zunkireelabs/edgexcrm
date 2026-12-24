// POST /api/v1/inbox/conversations/[id]/draft
// Approve an AI draft: flips status=draft → queued → sent via sendMessage.
// Body: { draft_message_id: string }

import { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/api/auth";
import {
  apiUnauthorized,
  apiForbidden,
  apiNotFound,
  apiSuccess,
  apiError,
} from "@/lib/api/response";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { sendMessage } from "@/lib/inbox/send-message";
import { HIDDEN_VALUE, HIDDEN_VALUE_MESSAGE } from "@/lib/inbox/hidden-values";
import { canAccessConversationLead } from "@/lib/inbox/scope";
import { replyLock } from "@/lib/inbox/claim";
import { rowAcceptRequired } from "@/lib/inbox/claim-rules";
import { loadChatPrivacy, type PrivacyChat } from "@/lib/inbox/contact-privacy";
import { toClientSendResult } from "@/lib/inbox/message-shape";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();

  const { id } = await params;
  const supabase = await createServiceClient();

  // Verify conversation access
  const { data: conv } = await supabase
    .from("conversations")
    .select("id, tenant_id, lead_id, contact_phone, channel_id, provider, status, assignee_type, assigned_to_user_id, meta, inbox_channels(accept_required:meta->accept_required)")
    .eq("id", id)
    .eq("tenant_id", auth.tenantId)
    .maybeSingle();

  if (!conv) return apiNotFound("Conversation");

  const userClient = await createClient();
  const canAccess = await canAccessConversationLead(
    { user: userClient, service: supabase },
    auth,
    (conv as { lead_id: string | null }).lead_id,
    (conv as { provider: string | null }).provider,
    conv as { channel_id: string | null; status: string | null; assignee_type: string | null; assigned_to_user_id: string | null; meta: unknown }
  );
  if (!canAccess) return apiForbidden();

  // Website chats: only the person who accepted the chat may send (approve) a reply.
  const locked = await replyLock(
    supabase,
    {
      ...(conv as { provider: string | null; assignee_type: string | null; assigned_to_user_id: string | null }),
      accept_required: rowAcceptRequired(conv),
    },
    auth.userId
  );
  if (locked) return locked;

  const body = await request.json().catch(() => ({})) as { draft_message_id?: string };
  if (!body.draft_message_id) {
    return apiError("VALIDATION_ERROR", "draft_message_id is required", 422);
  }

  // Fetch draft content
  const { data: draft } = await supabase
    .from("messages")
    .select("content_text, status")
    .eq("id", body.draft_message_id)
    .eq("tenant_id", auth.tenantId)
    .eq("conversation_id", id)
    .maybeSingle();

  if (!draft) return apiNotFound("Draft message");
  if ((draft as { status: string }).status !== "draft") {
    return apiError("CONFLICT", "Message is not in draft status", 409);
  }

  const content = (draft as { content_text: string | null }).content_text ?? "";

  const result = await sendMessage({
    tenantId: auth.tenantId,
    conversationId: id,
    content,
    author: { type: "human_agent", userId: auth.userId },
    fromDraftMessageId: body.draft_message_id,
  });

  if (result.error === HIDDEN_VALUE) return apiError(HIDDEN_VALUE, HIDDEN_VALUE_MESSAGE, 422);

  const hideError = !!result.error && !(await loadChatPrivacy(supabase, auth, conv as unknown as PrivacyChat)).fullDetails;
  return apiSuccess(toClientSendResult(result, hideError));
}
