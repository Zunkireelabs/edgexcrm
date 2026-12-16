// PATCH  /api/v1/inbox/channels/[id] — update a channel's token/display name (admin only)
// DELETE /api/v1/inbox/channels/[id] — remove a channel (admin only; cascades conversations + messages)

import { NextRequest } from "next/server";
import { authenticateRequest, requireAdmin } from "@/lib/api/auth";
import {
  apiUnauthorized,
  apiForbidden,
  apiSuccess,
  apiNotFound,
  apiValidationError,
  apiInternalError,
} from "@/lib/api/response";
import { scopedClient } from "@/lib/supabase/scoped";
import { encryptToken } from "@/lib/inbox/crypto";
import { createRequestLogger } from "@/lib/logger";
import { channelCoversContact, parseWhatsappAiSettings, readWhatsappAiConfig } from "@/lib/inbox/whatsapp-ai-config";

export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const requestId = crypto.randomUUID();
  const log = createRequestLogger({
    requestId,
    method: "PATCH",
    path: "/api/v1/inbox/channels/[id]",
  });

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!requireAdmin(auth)) return apiForbidden();

  const { id } = await params;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return apiValidationError({ body: ["Invalid JSON"] });
  }

  const b = body as Record<string, unknown>;
  const accessToken = typeof b.access_token === "string" ? b.access_token.trim() : undefined;
  const displayName = typeof b.display_name === "string" ? b.display_name.trim() : undefined;
  const wabaId = typeof b.waba_id === "string" ? b.waba_id.trim() : undefined;
  const acceptRequired = b.accept_required;
  let whatsappAi: ReturnType<typeof parseWhatsappAiSettings> | null = null;
  if (b.whatsapp_ai !== undefined) {
    whatsappAi = parseWhatsappAiSettings(b.whatsapp_ai);
    if (!whatsappAi.ok) return apiValidationError(whatsappAi.errors);
  }

  const errors: Record<string, string[]> = {};
  if (accessToken !== undefined && !accessToken) errors.access_token = ["Cannot be blank"];
  if (displayName !== undefined && !displayName) errors.display_name = ["Cannot be blank"];
  if (wabaId && !/^\d+$/.test(wabaId)) errors.waba_id = ["Digits only"];
  if (acceptRequired !== undefined && typeof acceptRequired !== "boolean") errors.accept_required = ["Must be true or false"];
  if (accessToken === undefined && displayName === undefined && wabaId === undefined && acceptRequired === undefined && !whatsappAi) {
    errors.body = ["Provide access_token, display_name, waba_id and/or accept_required"];
  }
  if (Object.keys(errors).length > 0) return apiValidationError(errors);

  const db = await scopedClient(auth);

  const { data: existing } = await db
    .from("inbox_channels")
    .select("id, provider, meta")
    .eq("id", id)
    .maybeSingle();

  if (!existing) return apiNotFound("Channel");
  if (acceptRequired !== undefined && (existing as { provider?: string }).provider !== "whatsapp") {
    return apiValidationError({ accept_required: ["This setting is for WhatsApp channels only"] });
  }

  const existingMeta = (existing as { meta?: Record<string, unknown> | null }).meta ?? {};
  if (whatsappAi && (existing as { provider?: string }).provider !== "whatsapp") {
    return apiValidationError({ whatsapp_ai: ["This setting is for WhatsApp channels only"] });
  }
  const acceptWillBe = typeof acceptRequired === "boolean" ? acceptRequired : existingMeta.accept_required === true;
  const aiModeWillBe = whatsappAi?.ok ? whatsappAi.value.mode : readWhatsappAiConfig(existingMeta).mode;
  if (aiModeWillBe === "test" && !acceptWillBe) {
    return apiValidationError(
      whatsappAi
        ? { whatsapp_ai: ["Turn on \"Counselors must accept a chat before replying\" first. The AI hands chats to counselors, and that is how they take them."] }
        : { accept_required: ["Turn off AI replies on WhatsApp first. The AI hands chats to counselors, and that is how they take them."] }
    );
  }

  const patch: Record<string, unknown> = {};
  if (wabaId !== undefined || acceptRequired !== undefined || whatsappAi) {
    // Merge into meta (keeps health and any other keys); an empty waba_id clears it.
    const meta = { ...((existing as { meta?: Record<string, unknown> | null }).meta ?? {}) };
    if (wabaId) meta.waba_id = wabaId;
    else if (wabaId !== undefined) delete meta.waba_id;
    if (acceptRequired !== undefined) meta.accept_required = acceptRequired;
    if (whatsappAi?.ok) meta.whatsapp_ai = whatsappAi.value;
    patch.meta = meta;
  }
  if (displayName !== undefined) patch.display_name = displayName;
  if (accessToken !== undefined) {
    try {
      patch.access_token = encryptToken(accessToken);
    } catch (err) {
      log.error({ err }, "inbox channel update: failed to encrypt token");
      return apiInternalError();
    }
  }

  const { data, error } = await db
    .from("inbox_channels")
    .update(patch)
    .eq("id", id)
    .select("id, provider, external_account_id, display_name, status, updated_at")
    .single();

  if (error) {
    log.error({ err: error, channelId: id }, "inbox channel update: failed");
    return apiInternalError();
  }

  // Switching AI replies off, or taking a number off the list, takes the AI out of those chats too. Otherwise they would keep
  // saying "AI replying" with nobody answering.
  if (whatsappAi?.ok) {
    let offError: unknown = null;
    if (whatsappAi.value.mode === "off") {
      ({ error: offError } = await db.from("conversations").update({ ai_autonomy: "off" }).eq("channel_id", id).eq("ai_autonomy", "autonomous"));
    } else {
      const { data: chats, error: readError } = await db.from("conversations").select("id, external_contact_id").eq("channel_id", id).eq("ai_autonomy", "autonomous");
      offError = readError;
      // status "active": the question here is only who is on the list, not whether the number is connected right now
      const gone = ((chats ?? []) as unknown as { id: string; external_contact_id: string }[])
        .filter((c) => !channelCoversContact({ status: "active", meta: patch.meta }, c.external_contact_id))
        .map((c) => c.id);
      if (!offError && gone.length > 0) {
        ({ error: offError } = await db.from("conversations").update({ ai_autonomy: "off" }).eq("channel_id", id).eq("ai_autonomy", "autonomous").in("id", gone));
      }
    }
    if (offError) {
      log.error({ err: offError, channelId: id }, "inbox channel update: AI is off, but its chats could not be switched off");
      return apiInternalError();
    }
  }

  return apiSuccess({ channel: data });
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const requestId = crypto.randomUUID();
  const log = createRequestLogger({
    requestId,
    method: "DELETE",
    path: "/api/v1/inbox/channels/[id]",
  });

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!requireAdmin(auth)) return apiForbidden();

  const { id } = await params;

  const db = await scopedClient(auth);

  // Verify the channel exists + belongs to this tenant before deleting
  const { data: existing } = await db
    .from("inbox_channels")
    .select("id, provider, display_name")
    .eq("id", id)
    .maybeSingle();

  if (!existing) return apiNotFound("Channel");

  // messages.channel_id has no ON DELETE action (044:121), so a channel with
  // messages can't be deleted directly. Delete its conversations first —
  // conversations.channel_id cascades to messages via conversation_id (044:63,120) —
  // then delete the now-childless channel.
  const { error: conversationsError } = await db
    .from("conversations")
    .delete()
    .eq("channel_id", id);

  if (conversationsError) {
    log.error({ err: conversationsError, channelId: id }, "inbox channel delete: failed to clear conversations");
    return apiInternalError();
  }

  const { error } = await db.from("inbox_channels").delete().eq("id", id);

  if (error) {
    log.error({ err: error, channelId: id }, "inbox channel delete: failed");
    return apiInternalError();
  }

  return apiSuccess({ deleted: true });
}
