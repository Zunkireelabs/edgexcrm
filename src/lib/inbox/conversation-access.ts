// The inbox's "may this person open this chat?" check, shared by the chat's API routes (messages, templates).

import type { AuthContext } from "@/lib/api/auth";
import { apiForbidden, apiNotFound } from "@/lib/api/response";
import { canAccessConversationLead, type InboxScopeClients } from "@/lib/inbox/scope";

export interface AccessibleConversation {
  id: string;
  tenant_id: string;
  channel_id: string | null;
  provider: string | null;
  assignee_type: string | null;
  assigned_to_user_id: string | null;
}

export async function checkConversationAccess(
  clients: InboxScopeClients,
  auth: AuthContext,
  conversationId: string
): Promise<{ ok: true; conv: AccessibleConversation } | { ok: false; response: ReturnType<typeof apiForbidden> }> {
  const { data: conv } = await clients.service
    .from("conversations")
    .select("id, tenant_id, lead_id, channel_id, provider, assignee_type, assigned_to_user_id")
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

  return { ok: true, conv: conv as AccessibleConversation };
}
