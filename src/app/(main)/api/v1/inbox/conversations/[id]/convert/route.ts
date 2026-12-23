// POST /api/v1/inbox/conversations/[id]/convert  (no body)
// Turns a chat into a lead using the details the server holds, so they never have to pass through the browser.

import { NextRequest } from "next/server";
import { authenticateRequest, requireAdmin } from "@/lib/api/auth";
import { apiUnauthorized, apiForbidden, apiNotFound, apiSuccess, apiError } from "@/lib/api/response";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { refreshCallbackTasks } from "@/lib/inbox/ai-reply/callback-task";
import { canAccessConversationLead } from "@/lib/inbox/scope";
import { canReply, rowAcceptRequired } from "@/lib/inbox/claim-rules";
import { canOpenLead } from "@/lib/inbox/conversation-shape";
import { convertConversation, type ConvertibleConversation } from "@/lib/inbox/convert";

export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();

  const { id } = await params;
  const supabase = await createServiceClient();
  const { data } = await supabase
    .from("conversations")
    .select("id, lead_id, channel_id, provider, status, assignee_type, assigned_to_user_id, contact_display_name, contact_phone, meta, inbox_channels(accept_required:meta->accept_required)")
    .eq("id", id)
    .eq("tenant_id", auth.tenantId)
    .maybeSingle();
  if (!data) return apiNotFound("Conversation");
  const conv = data as unknown as ConvertibleConversation & { channel_id: string | null; status: string | null; assignee_type: string | null; assigned_to_user_id: string | null };

  const clients = { user: await createClient(), service: supabase };
  if (!(await canAccessConversationLead(clients, auth, conv.lead_id, conv.provider, conv))) return apiForbidden();
  if (!requireAdmin(auth) && !canReply({ ...conv, accept_required: rowAcceptRequired(data) }, auth.userId)) {
    return apiError("NOT_CHAT_OWNER", "Only the person handling this chat or an admin can turn it into a lead.", 403);
  }

  const done = await convertConversation(supabase, { tenantId: auth.tenantId, industryId: auth.industryId, actorId: auth.userId, conv });
  if (!done) return apiError("CONVERT_FAILED", "Couldn't create lead. Try again.", 500);

  await refreshCallbackTasks(auth.tenantId, id, supabase);

  const open = await canOpenLead(clients, auth, done.leadId);
  return apiSuccess({ result: done.result, ...(open && { lead_id: done.leadId }) });
}
