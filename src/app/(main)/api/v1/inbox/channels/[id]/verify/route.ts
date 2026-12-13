// POST /api/v1/inbox/channels/[id]/verify — check a WhatsApp connection (admin only).
//   body: { register?: { pin: string } } — with register, first registers the number with Meta (explicit admin action).
// Saves only meta.health; never changes the channel's status. Never returns the token; the PIN is never logged or stored.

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
import { decryptToken } from "@/lib/inbox/crypto";
import { checkWhatsAppHealth, isValidPin, registerWhatsAppNumber } from "@/lib/inbox/whatsapp-health";
import { createRequestLogger } from "@/lib/logger";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const log = createRequestLogger({ requestId: crypto.randomUUID(), method: "POST", path: "/api/v1/inbox/channels/[id]/verify" });

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!requireAdmin(auth)) return apiForbidden();

  const { id } = await params;
  const body = (await request.json().catch(() => ({}))) as { register?: { pin?: unknown } };
  const pin = body.register?.pin;
  if (body.register && !isValidPin(pin)) return apiValidationError({ pin: ["The PIN must be 6 digits."] });

  const db = await scopedClient(auth);
  const { data } = await db
    .from("inbox_channels")
    .select("id, provider, external_account_id, access_token, meta")
    .eq("id", id)
    .maybeSingle();
  const channel = data as { id: string; provider: string; external_account_id: string; access_token: string | null; meta: Record<string, unknown> | null } | null;
  if (!channel) return apiNotFound("Channel");
  if (channel.provider !== "whatsapp") return apiValidationError({ provider: ["Only WhatsApp connections can be checked."] });
  if (!channel.access_token) return apiValidationError({ access_token: ["This connection has no access token. Update the token first."] });

  let token: string;
  try {
    token = decryptToken(channel.access_token);
  } catch (err) {
    log.error({ err, channelId: id }, "inbox channel verify: failed to decrypt token");
    return apiInternalError();
  }

  const meta = channel.meta ?? {};
  let registerError: string | null = null;
  if (body.register && isValidPin(pin)) {
    const reg = await registerWhatsAppNumber({ phoneNumberId: channel.external_account_id, token, pin });
    if (!reg.ok) {
      registerError = `Registering the number failed: ${reg.error}`;
      log.warn({ channelId: id }, "inbox channel verify: register failed");
    }
  }

  // Always check afterwards, so the card shows the real state either way.
  const health = await checkWhatsAppHealth({
    phoneNumberId: channel.external_account_id,
    wabaId: typeof meta.waba_id === "string" ? meta.waba_id : null,
    token,
  });
  if (registerError) health.last_error = registerError;

  const { error } = await db
    .from("inbox_channels")
    .update({ meta: { ...meta, health } })
    .eq("id", id);
  if (error) {
    log.error({ err: error, channelId: id }, "inbox channel verify: failed to save health");
    return apiInternalError();
  }

  return apiSuccess(health);
}
