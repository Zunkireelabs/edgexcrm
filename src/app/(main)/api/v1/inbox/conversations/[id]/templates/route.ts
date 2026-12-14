// GET /api/v1/inbox/conversations/[id]/templates — the approved WhatsApp templates this chat can send (EDGEX-272).
//     → { templates, unsupportedCount }. Not WhatsApp → 422 NOT_WHATSAPP; no WABA id → 422 NO_WABA_ID; Meta failure → 502.

import { authenticateRequest } from "@/lib/api/auth";
import { apiUnauthorized, apiSuccess } from "@/lib/api/response";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { checkConversationAccess } from "@/lib/inbox/conversation-access";
import { loadConversationTemplates } from "@/lib/inbox/whatsapp-templates-server";

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();

  const { id } = await params;
  const supabase = await createServiceClient();
  const access = await checkConversationAccess({ user: await createClient(), service: supabase }, auth, id);
  if (!access.ok) return access.response;

  const loaded = await loadConversationTemplates(supabase, auth.tenantId, access.conv);
  if (!loaded.ok) return loaded.response;
  return apiSuccess({ templates: loaded.templates, unsupportedCount: loaded.unsupportedCount });
}
