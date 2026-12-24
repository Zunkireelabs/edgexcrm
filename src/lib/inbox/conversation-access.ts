// The inbox's "may this person open this chat?" check, shared by the chat's API routes (messages, templates).

import type { AuthContext } from "@/lib/api/auth";
import { apiForbidden, apiNotFound } from "@/lib/api/response";
import { canAccessConversationLead, type InboxScopeClients } from "@/lib/inbox/scope";
import { rowAcceptRequired } from "@/lib/inbox/claim-rules";

export interface AccessibleConversation {
  id: string;
  tenant_id: string;
  lead_id: string | null;
  contact_phone: string | null;
  meta: unknown;
  channel_id: string | null;
  provider: string | null;
  assignee_type: string | null;
  assigned_to_user_id: string | null;
  /** The WhatsApp channel's "must accept" switch, for the reply lock. */
  accept_required: boolean;
}

export async function checkConversationAccess(
  clients: InboxScopeClients,
  auth: AuthContext,
  conversationId: string
): Promise<{ ok: true; conv: AccessibleConversation } | { ok: false; response: ReturnType<typeof apiForbidden> }> {
  const { data: conv } = await clients.service
    .from("conversations")
    .select("id, tenant_id, lead_id, contact_phone, channel_id, provider, status, assignee_type, assigned_to_user_id, meta, inbox_channels(accept_required:meta->accept_required)")
    .eq("id", conversationId)
    .eq("tenant_id", auth.tenantId)
    .maybeSingle();

  if (!conv) return { ok: false, response: apiNotFound("Conversation") as ReturnType<typeof apiForbidden> };

  const canAccess = await canAccessConversationLead(
    clients,
    auth,
    (conv as { lead_id: string | null }).lead_id,
    (conv as { provider: string | null }).provider,
    conv as { channel_id: string | null; status: string | null; assignee_type: string | null; assigned_to_user_id: string | null; meta: unknown }
  );
  if (!canAccess) return { ok: false, response: apiForbidden() };

  const row = conv as Omit<AccessibleConversation, "accept_required">;
  return { ok: true, conv: { ...row, accept_required: rowAcceptRequired(conv) } };
}
