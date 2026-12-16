// Meta webhook receiver — handles WhatsApp (live); Messenger/Instagram remain stubs (3b/3c).
//
// GET  = hub-challenge verification (already real)
// POST = HMAC verify → parse → route to tenant by phone_number_id → enqueue to events
//
// Status callbacks (delivered/read) are processed here in 3a and patched forward-only.
// Choice logged in PR: shipping status updates in 3a keeps the route self-contained.
// If it balloons later, split into a dedicated status processor in 3b.

import { NextRequest, NextResponse, after } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import { getAdapter } from "@/lib/inbox/adapters";
import type { StatusEventResult } from "@/lib/inbox/adapters/types";
import { logger } from "@/lib/logger";
import { processInboundEventsByIds } from "@/lib/inbox/process-inbound";
import { applyStatusUpdate } from "@/lib/inbox/status";

type MetaProvider = "whatsapp" | "messenger" | "instagram";

const SUPPORTED_PROVIDERS: MetaProvider[] = ["whatsapp", "messenger", "instagram"];

/** Postgres class 22: the value itself is wrong, so the same value fails every time. Anything else may work later. */
function isBadData(error: { code?: string | null }): boolean {
  return !!error.code?.startsWith("22");
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ provider: string }> }
) {
  const { provider } = await params;

  if (!SUPPORTED_PROVIDERS.includes(provider as MetaProvider)) {
    return new NextResponse("Not Found", { status: 404 });
  }

  // Delegate handshake to the adapter so future providers can customise verify-token lookup.
  // For WhatsApp we still check META_WEBHOOK_VERIFY_TOKEN directly here — the adapter's
  // verifyWebhook() reads the same env var, but it throws if INBOX_WHATSAPP_ENABLED is unset.
  // To keep the webhook URL registerable before the flag is enabled, we implement the GET
  // check inline (matches the adapter logic exactly).
  const { searchParams } = new URL(request.url);
  const mode = searchParams.get("hub.mode");
  const token = searchParams.get("hub.verify_token");
  const challenge = searchParams.get("hub.challenge");

  const configToken = process.env.META_WEBHOOK_VERIFY_TOKEN;
  if (!configToken || mode !== "subscribe" || token !== configToken || !challenge) {
    return new NextResponse("Forbidden", { status: 403 });
  }

  return new NextResponse(challenge, { status: 200 });
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ provider: string }> }
) {
  const { provider } = await params;

  if (!SUPPORTED_PROVIDERS.includes(provider as MetaProvider)) {
    return NextResponse.json({ error: "Unknown provider" }, { status: 404 });
  }

  // Read raw body before anything else (required for HMAC verification)
  const rawBody = Buffer.from(await request.arrayBuffer());
  const sigHeader = request.headers.get("x-hub-signature-256");

  let adapter;
  try {
    adapter = getAdapter(provider as MetaProvider);
  } catch {
    // Provider not in registry (shouldn't happen with the guard above, but be safe)
    return NextResponse.json({ received: true }, { status: 200 });
  }

  // Verify HMAC signature — 403 on bad sig, always fast-ack on pass
  if (!adapter.verifySignature(rawBody, sigHeader)) {
    logger.warn({ provider, sig: sigHeader }, "meta webhook: invalid signature");
    return NextResponse.json({ error: "Invalid signature" }, { status: 403 });
  }

  let payload: unknown;
  try {
    // Postgres can't store a NUL character, so one in a message would make every save fail. It is invisible: drop it.
    payload = JSON.parse(rawBody.toString("utf8"), (_key, v) => (typeof v === "string" ? v.replaceAll("\u0000", "") : v));
  } catch {
    // Malformed body — fast-ack so Meta doesn't retry with the same bad payload
    logger.warn({ provider }, "meta webhook: invalid JSON body");
    return NextResponse.json({ received: true }, { status: 200 });
  }

  const supabase = await createServiceClient();

  // Something in this delivery could not be saved. We then answer 500, and Meta sends the whole delivery again (for up to 7
  // days). What was already saved is safe to receive twice: messages are unique per provider id, statuses only move forward.
  let saveFailed = false;

  // ── Status callbacks (delivered/read/failed) ────────────────────────────────────────
  let statusResults: StatusEventResult[];
  try {
    statusResults = adapter.parseStatusEvent(payload);
  } catch {
    statusResults = [];
  }

  // Each status is matched inside its own channel (phone_number_id). A status that beats our
  // provider_message_id write is parked as an inbox.status_pending event; ops-inbox-process applies it later.
  for (const s of statusResults) {
    try {
      const { data: statusChannel, error: statusChannelErr } = await supabase
        .from("inbox_channels")
        .select("id, tenant_id")
        .eq("provider", provider)
        .eq("external_account_id", s.channelRef ?? "")
        .eq("status", "active") // same rule as inbound: an inactive channel's statuses are ignored
        .maybeSingle();
      if (statusChannelErr) throw new Error(`channel lookup failed: ${statusChannelErr.message}`);
      if (!statusChannel) {
        logger.debug({ provider, channelRef: s.channelRef }, "meta webhook: status for an unknown channel, skipped");
        continue;
      }
      const ch = statusChannel as { id: string; tenant_id: string };
      const outcome = await applyStatusUpdate(supabase, ch.id, s);
      if (outcome === "not_found") {
        const { error: parkErr } = await supabase.from("events").insert({
          tenant_id: ch.tenant_id,
          type: "inbox.status_pending",
          entity_type: "inbox_channel",
          entity_id: ch.id,
          payload: s,
          status: "pending",
        });
        if (parkErr && !isBadData(parkErr)) throw new Error(`could not park the status: ${parkErr.message}`);
      }
    } catch (err) {
      // One bad status must never stop the others or the inbound messages below.
      saveFailed = true;
      logger.error({ err, providerMessageId: s.providerMessageId }, "meta webhook: status update failed");
    }
  }

  // ── Inbound messages ─────────────────────────────────────────────────────────
  let messages;
  try {
    messages = adapter.parseInboundEvent(payload);
  } catch (err) {
    // Adapter not enabled, or a payload we can't read: sending the same thing again won't help, so ack it, but never silently.
    logger.error({ err, provider }, "meta webhook: could not read the messages in this delivery");
    return NextResponse.json({ received: true }, { status: saveFailed ? 500 : 200 });
  }

  const phoneNumberIds = Array.from(new Set(messages.map((m) => m.channelRef)));
  logger.info(
    {
      provider,
      phoneNumberIds,
      statusUpdateCount: statusResults.length,
      messageCount: messages.length,
    },
    "meta webhook: accepted"
  );

  if (messages.length === 0) {
    return NextResponse.json({ received: !saveFailed }, { status: saveFailed ? 500 : 200 });
  }

  let enqueued = 0;
  const enqueuedEventIds: string[] = [];

  for (const msg of messages) {
    // Route to tenant via inbox_channels(provider, external_account_id = channelRef)
    const { data: channelRow, error: channelErr } = await supabase
      .from("inbox_channels")
      .select("id, tenant_id, provider, external_account_id, status")
      .eq("provider", provider)
      .eq("external_account_id", msg.channelRef)
      .maybeSingle();

    if (channelErr) {
      // Not "no such channel": we couldn't look. Dropping it here would lose the message.
      logger.error({ err: channelErr, provider, channelRef: msg.channelRef }, "meta webhook: channel lookup failed, asking Meta to retry");
      saveFailed = true;
      continue;
    }

    if (!channelRow || (channelRow as { status: string }).status !== "active") {
      // No channel connected or channel is inactive — silently drop (don't 500)
      logger.warn(
        { provider, channelRef: msg.channelRef },
        "meta webhook: no active channel for channelRef — dropping message"
      );
      continue;
    }

    const ch = channelRow as { id: string; tenant_id: string; provider: string; external_account_id: string };

    const { data: inserted, error } = await supabase
      .from("events")
      .insert({
        tenant_id: ch.tenant_id,
        type: "inbox.inbound_received",
        entity_type: "inbox_channel",
        entity_id: ch.id,
        payload: {
          channel_id: ch.id,
          tenant_id: ch.tenant_id,
          provider: ch.provider,
          external_contact_id: msg.externalContactId,
          contact_phone: msg.contactPhone,
          contact_display_name: msg.contactDisplayName,
          contact_bsuid: msg.contactBsuid ?? null,
          provider_message_id: msg.providerMessageId,
          provider_timestamp: msg.providerTimestamp,
          content_text: msg.contentText,
          attachments: msg.attachments,
          interactive_reply: msg.interactiveReply ?? null,
        },
        status: "pending",
      })
      .select("id")
      .single();

    if (error && isBadData(error)) {
      // Asking Meta to send the same thing again can't help, and endless 500s could get the webhook switched off.
      logger.error({ err: error, channelId: ch.id, providerMessageId: msg.providerMessageId }, "meta webhook: the database refuses this message, it is NOT saved");
    } else if (error || !inserted) {
      logger.error({ err: error, channelId: ch.id }, "meta webhook: failed to enqueue event, asking Meta to retry");
      saveFailed = true;
    } else {
      enqueued++;
      enqueuedEventIds.push((inserted as { id: string }).id);
    }
  }

  // S2-B (re-scoped Phase 3b): process the event(s) THIS call just enqueued right after
  // the response goes out, instead of waiting for the */15 drain cron — the gap between
  // those two paths was up to 15 minutes of a student's message not showing up anywhere.
  // after() is guaranteed to run even though the response has already been sent; a
  // failure inside it must never change what Meta sees, so it's deliberately not awaited
  // and errors are swallowed here (processInboundEventsByIds already logs internally) —
  // the cron remains the safety net for anything this misses (crash, timeout, cold start).
  if (enqueuedEventIds.length > 0) {
    after(async () => {
      try {
        await processInboundEventsByIds(enqueuedEventIds);
      } catch (err) {
        logger.error({ err, eventIds: enqueuedEventIds }, "meta webhook: after() inbound processing failed");
      }
    });
  }

  // Fast-ack 200 once everything is saved. Anything else is a 500, which Meta retries.
  return NextResponse.json({ received: !saveFailed, enqueued }, { status: saveFailed ? 500 : 200 });
}
