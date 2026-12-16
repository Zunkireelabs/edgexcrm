// "Give back to AI" (EDGEX-291), for a WhatsApp chat.
// GET  /api/v1/inbox/conversations/[id]/give-back  → { allowed }: should this person be offered the button right now?
// POST /api/v1/inbox/conversations/[id]/give-back  → the chat's owner or an admin hands it back to the AI.
// The AI does not answer anything already in the chat: it waits for the student's next message.

import { NextRequest } from "next/server";
import { authenticateRequest, requireAdmin, type AuthContext } from "@/lib/api/auth";
import { apiUnauthorized, apiForbidden, apiNotFound, apiSuccess, apiError } from "@/lib/api/response";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { createAuditLog } from "@/lib/api/audit";
import { canAccessConversationLead } from "@/lib/inbox/scope";
import { displayNameFor, writeSystemNote } from "@/lib/inbox/claim";
import { ownerOf } from "@/lib/inbox/claim-rules";
import { AI_SINCE_KEY, whyNotGiveBack } from "@/lib/inbox/whatsapp-ai";

type Meta = Record<string, unknown>;
interface Chat {
  id: string;
  provider: string;
  channel_id: string;
  lead_id: string | null;
  status: string;
  ai_autonomy: string;
  external_contact_id: string;
  contact_phone: string | null;
  assignee_type: string | null;
  assigned_to_user_id: string | null;
  meta: Meta | null;
}
type Ctx = { params: Promise<{ id: string }> };

/** The chat, if this person can read it and is its owner or an admin. Otherwise the response to send back. */
type Loaded = { response: Response } | { supabase: Awaited<ReturnType<typeof createServiceClient>>; chat: Chat };
async function load(auth: AuthContext, id: string): Promise<Loaded> {
  const supabase = await createServiceClient();
  const { data } = await supabase
    .from("conversations")
    .select("id, provider, channel_id, lead_id, status, ai_autonomy, external_contact_id, contact_phone, assignee_type, assigned_to_user_id, meta, inbox_channels(accept_required:meta->accept_required)")
    .eq("id", id)
    .eq("tenant_id", auth.tenantId)
    .eq("provider", "whatsapp")
    .maybeSingle();
  if (!data) return { response: apiNotFound("Conversation") };
  const chat = data as unknown as Chat;
  if (!(await canAccessConversationLead({ user: await createClient(), service: supabase }, auth, chat.lead_id, chat.provider, chat))) {
    return { response: apiNotFound("Conversation") };
  }
  if (ownerOf(chat) !== auth.userId && !requireAdmin(auth)) {
    return { response: apiForbidden("Only the person handling this chat or an admin can give it back to the AI.") };
  }
  return { supabase, chat };
}

export async function GET(_request: NextRequest, { params }: Ctx): Promise<Response> {
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  const found = await load(auth, (await params).id);
  if ("response" in found) return apiSuccess({ allowed: false });
  return apiSuccess({ allowed: (await whyNotGiveBack(found.supabase, auth.tenantId, found.chat)) === null });
}

export async function POST(_request: NextRequest, { params }: Ctx): Promise<Response> {
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  const { id } = await params;
  const found = await load(auth, id);
  if ("response" in found) return found.response;
  const { supabase, chat } = found;

  const refused = await whyNotGiveBack(supabase, auth.tenantId, chat);
  if (refused) return apiError("GIVE_BACK_NOT_ALLOWED", refused, 409);

  const { needs_human: _flag, wa_request: _request_, callback_task_id: _task, ...kept } = chat.meta ?? {};
  void _flag;
  void _request_;
  void _task;
  // One conditional write: only if the owner, the status and the AI setting are still what we just read.
  let write = supabase
    .from("conversations")
    .update({ assignee_type: "unassigned", assigned_to_user_id: null, ai_autonomy: "autonomous", meta: { ...kept, [AI_SINCE_KEY]: new Date().toISOString() } })
    .eq("id", id)
    .eq("tenant_id", auth.tenantId)
    .eq("status", "open")
    .eq("ai_autonomy", chat.ai_autonomy);
  write = chat.assignee_type === null ? write.is("assignee_type", null) : write.eq("assignee_type", chat.assignee_type);
  write = chat.assigned_to_user_id === null ? write.is("assigned_to_user_id", null) : write.eq("assigned_to_user_id", chat.assigned_to_user_id);
  const { data: done, error } = await write.select("id").maybeSingle();
  if (error) return apiError("DB_ERROR", "Couldn't give the chat back. Please try again.", 500);
  if (!done) return apiError("CHAT_CHANGED", "This chat just changed. Refresh and try again.", 409);

  const name = await displayNameFor(supabase, auth.userId);
  await writeSystemNote(supabase, { tenantId: auth.tenantId, conversationId: id, channelId: chat.channel_id, userId: auth.userId, text: `${name} gave this chat back to the AI` });
  await createAuditLog({ tenantId: auth.tenantId, userId: auth.userId, action: "inbox.whatsapp_ai_give_back", entityType: "conversation", entityId: id });
  return apiSuccess({ conversation_id: id });
}
