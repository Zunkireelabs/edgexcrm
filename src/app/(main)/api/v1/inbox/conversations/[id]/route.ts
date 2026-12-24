// GET /api/v1/inbox/conversations/[id]
// PATCH /api/v1/inbox/conversations/[id]  (status, assignee, stage_tag)

import { NextRequest } from "next/server";
import { authenticateRequest, requireAdmin } from "@/lib/api/auth";
import {
  apiUnauthorized,
  apiForbidden,
  apiNotFound,
  apiSuccess,
  apiError,
  apiValidationError,
} from "@/lib/api/response";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { refreshCallbackTasks } from "@/lib/inbox/ai-reply/callback-task";
import { alertContactName } from "@/lib/inbox/contact-privacy";
import { createNotification, NotificationTypes } from "@/lib/notifications";
import { canAccessConversationLead, canSeeLinkedLead } from "@/lib/inbox/scope";
import { chatChangeLock, memberCanOpenInbox, mustAccept, ownerOf } from "@/lib/inbox/claim";
import { toClientConversations } from "@/lib/inbox/conversation-shape";
import { rowAcceptRequired } from "@/lib/inbox/claim-rules";

export async function GET(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();

  const { id } = await params;
  const supabase = await createServiceClient();

  const { data, error } = await supabase
    .from("conversations")
    .select("*, inbox_channels(id, provider, display_name, external_account_id, accept_required:meta->accept_required)")
    .eq("id", id)
    .eq("tenant_id", auth.tenantId)
    .maybeSingle();

  if (error || !data) return apiNotFound("Conversation");

  const conv = data as Record<string, unknown>;
  const userClient = await createClient();
  const canAccess = await canAccessConversationLead(
    { user: userClient, service: supabase },
    auth,
    conv.lead_id as string | null,
    conv.provider as string | null,
    conv as { channel_id: string | null; status: string | null; assignee_type: string | null; assigned_to_user_id: string | null; meta: unknown }
  );
  if (!canAccess) return apiForbidden();

  // Website chats are readable by every Inbox user, but the lead a chat is linked to is still its owner's business:
  // someone who can't see that lead gets the chat without the lead's name, email or phone.
  const canSeeLead = await canSeeLinkedLead({ user: userClient, service: supabase }, auth, conv.lead_id as string | null);
  const [shown] = await toClientConversations(supabase, auth, [conv], canSeeLead ? null : []);
  return apiSuccess(shown);
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();

  const { id } = await params;
  const supabase = await createServiceClient();

  // Access check (tenant + branch/counselor scoping) must run before any mutation —
  // editing must match viewing (same check as the GET handler above).
  const { data: conv } = await supabase
    .from("conversations")
    .select("id, lead_id, channel_id, status, assigned_to_user_id, assignee_type, ai_autonomy, provider, meta, inbox_channels(accept_required:meta->accept_required)")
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

  const provider = (conv as { provider: string | null }).provider;
  const acceptRequired = rowAcceptRequired(conv);

  // Website chats: only the person handling it (or an admin) may change it. Everyone else reads.
  const locked = await chatChangeLock(
    supabase,
    { ...(conv as { provider: string | null; assignee_type: string | null; assigned_to_user_id: string | null }), accept_required: acceptRequired },
    auth.userId,
    requireAdmin(auth)
  );
  if (locked) return locked;

  const body = await request.json().catch(() => ({})) as Record<string, unknown>;

  const allowed = ["status", "assignee_type", "assigned_to_user_id", "stage_tag", "ai_autonomy", "snoozed_until", "lead_id"];
  const patch: Record<string, unknown> = {};
  for (const key of allowed) {
    if (key in body) patch[key] = body[key];
  }

  // Website chats change owner only through Accept / Hand over / Take over (they leave a note and notify
  // the new owner). Letting this route move the owner too would let anyone bypass the "one owner" rule.
  if (
    mustAccept(provider, acceptRequired) &&
    ("assigned_to_user_id" in patch || "assignee_type" in patch)
  ) {
    return apiError("USE_CLAIM", `Use Accept or Hand over to change who handles a ${provider === "whatsapp" ? "WhatsApp" : "website"} chat.`, 409);
  }

  // EDGEX-306: who handles a chat is an owner/admin decision here (Accept, Hand over and Give back have their own routes),
  // and the person chosen must be able to open the Inbox.
  if ("assigned_to_user_id" in patch || "assignee_type" in patch) {
    if (!requireAdmin(auth)) return apiForbidden("Only an owner or admin can change who a chat is assigned to.");
    const target = patch.assigned_to_user_id;
    if (target && !(typeof target === "string" && (await memberCanOpenInbox(supabase, auth.tenantId, target)))) {
      return apiError("TARGET_CANNOT_OPEN_INBOX", "That person can't open the Inbox, so they can't take this chat.", 422);
    }
  }

  // Linking a chat decides who sees the student's details, so it is an owner/admin decision. (Convert has its own route.)
  if ("lead_id" in patch) {
    if (!requireAdmin(auth)) return apiForbidden("Only an owner or admin can change which lead a chat is linked to.");
    const leadId = patch.lead_id;
    if (leadId !== null) {
      const { data: lead } =
        typeof leadId === "string"
          ? await supabase.from("leads").select("id").eq("id", leadId).eq("tenant_id", auth.tenantId).is("deleted_at", null).maybeSingle()
          : { data: null };
      if (!lead) return apiValidationError({ lead_id: ["That lead doesn't exist."] });
    }
  }

  if ("ai_autonomy" in patch) {
    if (patch.ai_autonomy !== "off" && patch.ai_autonomy !== "suggest" && patch.ai_autonomy !== "autonomous") {
      return apiValidationError({ ai_autonomy: ["Must be off, suggest or autonomous"] });
    }
    if (provider === "whatsapp") {
      if (!requireAdmin(auth) && ownerOf(conv as { assignee_type: string | null; assigned_to_user_id: string | null }) !== auth.userId) {
        return apiError("NOT_CHAT_OWNER", "Only the person handling this chat or an admin can change its AI setting.", 403);
      }
      // No AI answers on WhatsApp yet, so "on" would leave the student with nobody.
      if (patch.ai_autonomy !== "off") return apiError("AI_NOT_AVAILABLE", "The AI can't be turned on for WhatsApp chats yet.", 409);
    }
    // Switching AI back on means a person has looked at the chat: drop the "Needs a human" flag.
    const meta = (conv as { meta?: Record<string, unknown> | null }).meta;
    if (patch.ai_autonomy === "autonomous" && meta && "needs_human" in meta) {
      const { needs_human: _flag, ...rest } = meta;
      void _flag;
      patch.meta = rest;
    }
  }

  // A person taking a WhatsApp chat ends the AI for it. Removing the person doesn't switch it back on.
  const aiNow = (conv as { ai_autonomy?: string | null }).ai_autonomy;
  if (provider === "whatsapp" && patch.assigned_to_user_id && aiNow && aiNow !== "off") patch.ai_autonomy = "off";

  if (Object.keys(patch).length === 0) {
    return apiSuccess({});
  }

  const { data, error } = await supabase
    .from("conversations")
    .update(patch)
    .eq("id", id)
    .eq("tenant_id", auth.tenantId)
    .select("*, inbox_channels(id, provider, display_name, external_account_id, accept_required:meta->accept_required)")
    .single();

  if (error || !data) return apiNotFound("Conversation");

  // Notify a newly-assigned user (skip self-assignment and no-op re-assignment).
  const oldAssignee = (conv as { assigned_to_user_id?: string | null }).assigned_to_user_id ?? null;
  const newAssignee =
    "assigned_to_user_id" in patch ? (patch.assigned_to_user_id as string | null) : undefined;
  if (newAssignee && newAssignee !== oldAssignee && newAssignee !== auth.userId) {
    const row = data as Record<string, unknown>;
    const contactName = await alertContactName(supabase, auth.tenantId, row.contact_display_name as string | null, row.contact_phone as string | null, "a contact");
    await createNotification({
      tenantId: auth.tenantId,
      userId: newAssignee,
      type: NotificationTypes.INBOX_ASSIGNED,
      title: "New conversation assigned",
      message: `You were assigned the conversation with ${contactName}`,
      link: `/inbox?conversation=${id}`,
    });
  }

  if ("lead_id" in patch) await refreshCallbackTasks(auth.tenantId, id, supabase);

  const linkedId = (data as { lead_id?: string | null }).lead_id ?? null;
  const canSeeLead = await canSeeLinkedLead({ user: userClient, service: supabase }, auth, linkedId);
  const [shown] = await toClientConversations(supabase, auth, [data as Record<string, unknown>], canSeeLead ? null : []);
  return apiSuccess(shown);
}
