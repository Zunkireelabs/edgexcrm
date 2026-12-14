// Server side of WhatsApp templates (EDGEX-272): the approved templates a chat's WhatsApp channel can send.
// Used by GET …/templates (to list) and POST …/messages (to re-check a pick; the client's copy is never trusted).

import { apiError } from "@/lib/api/response";
import { createServiceClient } from "@/lib/supabase/server";
import { decryptToken } from "./crypto";
import { logger } from "@/lib/logger";
import type { AccessibleConversation } from "./conversation-access";
import { listApprovedTemplates, toSupported, type Template } from "./whatsapp-templates";

export async function loadConversationTemplates(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  tenantId: string,
  conv: AccessibleConversation,
): Promise<{ ok: true; templates: Template[]; unsupportedCount: number } | { ok: false; response: Response }> {
  if (conv.provider !== "whatsapp") {
    return { ok: false, response: apiError("NOT_WHATSAPP", "Templates are only for WhatsApp chats.", 422) };
  }
  const { data } = await supabase
    .from("inbox_channels")
    .select("id, access_token, meta")
    .eq("id", conv.channel_id)
    .eq("tenant_id", tenantId)
    .maybeSingle();
  const channel = data as { id: string; access_token: string | null; meta: Record<string, unknown> | null } | null;
  const wabaId = typeof channel?.meta?.waba_id === "string" ? channel.meta.waba_id.trim() : "";
  if (!channel || !wabaId) {
    return {
      ok: false,
      response: apiError("NO_WABA_ID", "Add the WhatsApp Business Account ID in Settings → Communications to use templates.", 422),
    };
  }

  // Fail closed, like send-message.ts: never call Meta with a token we couldn't read.
  let token: string;
  try {
    if (!channel.access_token) throw new Error("no access token");
    token = decryptToken(channel.access_token);
  } catch (err) {
    logger.error({ err, channelId: channel.id }, "inbox templates: failed to decrypt token");
    return {
      ok: false,
      response: apiError("TOKEN_UNAVAILABLE", "The WhatsApp connection's access token can't be read. Ask an admin to reconnect it in Settings.", 500),
    };
  }

  const listed = await listApprovedTemplates({ wabaId, token });
  if (!listed.ok) return { ok: false, response: apiError("TEMPLATES_UNAVAILABLE", listed.message, 502) };
  const { supported, unsupportedCount } = toSupported(listed.templates);
  return { ok: true, templates: supported, unsupportedCount };
}
