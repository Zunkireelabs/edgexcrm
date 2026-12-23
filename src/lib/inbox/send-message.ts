// Unified sendMessage service.
// BOTH the human composer route AND a future AI tool call go through here —
// identical except for the author field. Full AI autonomy later = auto-approve
// policy over this one path, not new plumbing.

import { createServiceClient } from "@/lib/supabase/server";
import { logger } from "@/lib/logger";
import { getAdapter } from "./adapters";
import { decryptToken } from "./crypto";
import { messagePreview } from "./message-preview";
import { INBOX_MEDIA_BUCKET } from "./media";
import { counselorFirstNameFor } from "./claim";
import { getStorageProvider } from "@/lib/storage/provider";
import type { WidgetAsk, InboxProvider, InboxChannel, InboxConversation, TemplateContent, OutboundMediaRef } from "./adapters/types";
import { CONTACT_OPTED_OUT, OPT_OUT_CHECK_FAILED, honorsOptOut, isSendBlocked, type RestrictedSend } from "./opt-out";
import { containsHiddenValue, HIDDEN_VALUE } from "./hidden-values";
import { MetaSendError, formatStoredError, isRetryableStoredError } from "./meta-errors";

/** A retry was asked for a message that isn't a failed, retryable, text-only outbound row of this chat (or was already retried). */
export class RetryNotAllowedError extends Error {
  constructor(message = "This message can't be retried.") {
    super(message);
    this.name = "RetryNotAllowedError";
  }
}

// A note of a file that was never sent (no bytes stored): the bubble names it, and Retry is never offered for it.
function unsentNote(a: OutboundAttachmentInput) {
  return [{ type: a.type, filename: a.filename, mime_type: a.mimeType, error: "not sent" }];
}

// Saves a message as failed and READS the answer: supabase-js returns {error} instead of throwing, and a row left "queued" by
// an unnoticed write error is exactly the EDGEX-267 bug. Ids only in the log.
async function markFailed(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  tenantId: string,
  messageId: string,
  patch: { error: string; attachments?: unknown }
): Promise<void> {
  const { error } = await supabase.from("messages").update({ status: "failed", ...patch }).eq("id", messageId).eq("tenant_id", tenantId);
  if (error) logger.error({ messageId, tenantId, err: error.message }, "sendMessage: could not save the failed status (row may stay queued until the sweeper)");
}

// What a thrown send/upload error stores (with its Meta code) and shows (plain words), and whether Retry is offered.
function describeSendError(err: unknown): { stored: string; message: string; retryable: boolean } {
  if (err instanceof MetaSendError) {
    return { stored: formatStoredError(err.code, err.message), message: err.message, retryable: err.retryable };
  }
  const message = err instanceof Error ? err.message : String(err);
  return { stored: message, message, retryable: false };
}

// Outbound attachment the caller (the composer route) already has in hand — raw bytes,
// not yet uploaded anywhere. send-message.ts uploads to the provider FIRST (D4: Meta
// requires a media id before a message can reference it), then stores our own copy in
// inbox-media too, so the thread renders consistently and history survives Meta's
// retention even if the provider-side copy expires.
export interface OutboundAttachmentInput {
  bytes: Uint8Array;
  filename: string | null;
  mimeType: string;
  type: "image" | "document" | "audio" | "video";
}

export interface HumanAuthor {
  type: "human_agent";
  userId: string;
}

export interface AiAuthor {
  type: "ai_agent";
  aiMetadata: Record<string, unknown>;
}

export interface SystemAuthor {
  type: "system";
}

export interface SendMessageInput {
  tenantId: string;
  conversationId: string;
  content: string;
  author: HumanAuthor | AiAuthor | SystemAuthor;
  /** If provided, flip an existing draft row to sent instead of inserting a new row */
  fromDraftMessageId?: string;
  /**
   * A pre-approved provider template to send instead of/alongside free text.
   * Required to get past the session-window guard below once outside the
   * window; optional (and still valid) inside it. `content` is still stored
   * as the human-readable message-log entry either way — this only changes
   * what's actually transmitted to the provider.
   */
  template?: TemplateContent;
  /** A single file to send alongside/instead of text — see OutboundAttachmentInput. */
  attachment?: OutboundAttachmentInput;
  /**
   * Cards for the website chat widget (already shrunk, see ai-reply/blocks.ts). Passed to the adapter only: NOT stored in
   * EdgeX's database, so Inbox keeps showing `content` as plain text.
   */
  richBlocks?: unknown[];
  /** With richBlocks: the answer's own words only (the widget draws the cards under it). `content` stays the full plain text. */
  richText?: string;
  /** Ask the visitor for this detail under the message (website chat only; ignored by every other channel). */
  ask?: WidgetAsk;
  /** Re-send a failed outbound text row of this conversation (its own content_text is sent; `content` is ignored). */
  retryMessageId?: string;
  /** The one automatic message allowed after STOP: the confirmation of the STOP (or START) itself. */
  optOutConfirmation?: true;
}

export interface SendMessageResult {
  messageId: string;
  providerMessageId: string | null;
  status: string;
  error?: string;
  /** On a failed send: whether the Retry button may be offered. */
  retryable?: boolean;
  /** On OUTSIDE_SESSION_WINDOW: when the reply window closed (null when the contact never messaged). */
  windowClosedAt?: string | null;
}

interface ConversationRow {
  id: string;
  tenant_id: string;
  channel_id: string;
  provider: string;
  external_contact_id: string;
  contact_phone: string | null;
  contact_display_name: string | null;
  lead_id: string | null;
  ai_autonomy: string;
  meta?: Record<string, unknown> | null;
}

interface ChannelRow {
  id: string;
  tenant_id: string;
  provider: string;
  external_account_id: string;
  display_name: string;
  status: string;
  access_token: string | null;
  webhook_verify_token_hash: string | null;
  meta: Record<string, unknown>;
}

/**
 * Is this message covered by STOP? Null = a counselor's own words or a service template picked by a person: never restricted.
 * A template whose category is unknown counts as marketing, so a gap in the data can never let an offer through.
 */
function restrictedKind(input: SendMessageInput, retried: RetriedRow | null): RestrictedSend | null {
  if (input.optOutConfirmation) return null;
  if (input.author.type !== "human_agent" || retried?.author_type === "ai_agent" || retried?.author_type === "system") return "automated";
  const category = input.template ? templateCategory(input.template) : retried?.template_category;
  return category && !["UTILITY", "AUTHENTICATION"].includes(category) ? "marketing" : null;
}

/** What a retry needs to know about the failed message: a template is re-sent as text, so its category is read from the row. */
interface RetriedRow {
  author_type?: string | null;
  template_category?: string | null;
}

function templateCategory(t: TemplateContent): string {
  return t.category?.trim().toUpperCase() || "UNKNOWN";
}

export async function sendMessage(input: SendMessageInput): Promise<SendMessageResult> {
  // Where the time goes around the provider post, for one "sendMessage timing" log line (ms since start; ids and numbers only).
  const t0 = Date.now();
  const marks: Record<string, number> = {};
  const mark = (name: string) => {
    marks[name] = Date.now() - t0;
  };
  const supabase = await createServiceClient();

  // Load conversation + channel
  const { data: conv, error: convErr } = await supabase
    .from("conversations")
    .select("id, tenant_id, channel_id, provider, external_contact_id, contact_phone, contact_display_name, lead_id, ai_autonomy, meta")
    .eq("id", input.conversationId)
    .eq("tenant_id", input.tenantId)
    .single();

  if (convErr || !conv) {
    throw new Error(`Conversation not found: ${input.conversationId}`);
  }
  const conversation = conv as ConversationRow;

  const { data: ch, error: chErr } = await supabase
    .from("inbox_channels")
    .select("id, tenant_id, provider, external_account_id, display_name, status, access_token, webhook_verify_token_hash, meta")
    .eq("id", conversation.channel_id)
    .single();

  if (chErr || !ch) {
    throw new Error(`Channel not found: ${conversation.channel_id}`);
  }
  const channel = ch as ChannelRow;

  // Retry: read the failed row first; refuse files and non-retryable codes. The atomic flip below is the double-click guard.
  let retried: RetriedRow | null = null;
  if (input.retryMessageId) {
    const { data: failedRow } = await supabase
      .from("messages")
      .select("id, content_text, attachments, error, author_type, template_category")
      .eq("id", input.retryMessageId)
      .eq("tenant_id", input.tenantId)
      .eq("conversation_id", input.conversationId)
      .eq("direction", "outbound")
      .eq("status", "failed")
      .maybeSingle();
    const row = failedRow as ({ content_text: string | null; attachments: unknown[] | null; error: string | null } & RetriedRow) | null;
    if (!row || (row.attachments?.length ?? 0) > 0 || !isRetryableStoredError(row.error)) {
      throw new RetryNotAllowedError();
    }
    retried = row;
    // shortcut: a failed template is retried as its stored text (fine inside the 24 h window; outside, the guard below
    // refuses it clearly). Upgrade when templates are stored with their name + params (Phase 2b).
    input = { ...input, content: row.content_text ?? "", attachment: undefined, template: undefined };
  }

  // A masked phone or email must never reach a student. Retries and automatic messages resend stored text and aren't checked.
  if (input.author.type === "human_agent" && !input.retryMessageId && containsHiddenValue(input.content)) {
    return { messageId: "", providerMessageId: null, status: "failed", error: HIDDEN_VALUE, retryable: false };
  }

  // A draft is sent only in its own chat. Checked here, before anything is saved, sent or switched off.
  if (input.fromDraftMessageId) {
    const { data: draft } = await supabase
      .from("messages")
      .select("id")
      .eq("id", input.fromDraftMessageId)
      .eq("tenant_id", input.tenantId)
      .eq("conversation_id", input.conversationId)
      .eq("status", "draft")
      .maybeSingle();
    if (!draft) throw new Error(`Draft message not found or already sent: ${input.fromDraftMessageId}`);
  }

  mark("loaded");
  const adapter = getAdapter(conversation.provider as InboxProvider);

  // Session-window guard: enforce for providers that require templates outside the window.
  // A caller-supplied template clears this guard even outside the window (that's the
  // whole point of a template — Meta's actual rule) — only fail when we're outside the
  // window AND no template was given, so the rep gets a clear error instead of a silent
  // Meta rejection.
  if (!input.template && adapter.capabilities.requiresTemplateOutsideWindow && adapter.capabilities.sessionWindowHours !== null) {
    const windowHours = adapter.capabilities.sessionWindowHours;

    const { data: latestInbound } = await supabase
      .from("messages")
      .select("provider_timestamp, created_at")
      .eq("conversation_id", input.conversationId)
      .eq("tenant_id", input.tenantId)
      .eq("direction", "inbound")
      .order("provider_timestamp", { ascending: false, nullsFirst: false })
      .limit(1)
      .maybeSingle();

    const lastInboundTs = latestInbound
      ? ((latestInbound as { provider_timestamp: string | null; created_at: string }).provider_timestamp ??
          (latestInbound as { provider_timestamp: string | null; created_at: string }).created_at)
      : null;

    const outsideWindow =
      !lastInboundTs ||
      Date.now() - new Date(lastInboundTs).getTime() > windowHours * 3600 * 1000;

    if (outsideWindow) {
      logger.warn(
        { conversationId: input.conversationId, provider: conversation.provider, lastInboundTs },
        `OUTSIDE_SESSION_WINDOW: no inbound message in the last ${windowHours}h — a pre-approved template is required`
      );
      // No row and no provider call: the route turns this into a 422 the composer shows.
      return {
        messageId: "",
        providerMessageId: null,
        status: "failed",
        error: "OUTSIDE_SESSION_WINDOW",
        retryable: false,
        windowClosedAt: lastInboundTs
          ? new Date(new Date(lastInboundTs).getTime() + windowHours * 3600 * 1000).toISOString()
          : null,
      };
    }
  }

  // STOP: the one place every WhatsApp message is checked. Runs last before anything is saved or sent.
  const restricted = honorsOptOut(conversation.provider) ? restrictedKind(input, retried) : null;
  if (restricted) {
    const bsuid = conversation.meta?.wa_bsuid;
    let refused: string | null;
    try {
      const blocked = await isSendBlocked(supabase, {
        tenantId: input.tenantId,
        provider: conversation.provider,
        contact: { ...conversation, bsuid: typeof bsuid === "string" ? bsuid : null },
        kind: restricted,
      });
      refused = blocked ? CONTACT_OPTED_OUT : null;
    } catch (err) {
      logger.error({ err, conversationId: input.conversationId }, "sendMessage: could not check STOP, nothing was sent");
      refused = OPT_OUT_CHECK_FAILED;
    }
    if (refused) {
      logger.info({ conversationId: input.conversationId, kind: restricted, refused }, "sendMessage: held back because of STOP");
      return { messageId: "", providerMessageId: null, status: "failed", error: refused, retryable: false };
    }
  }

  // A person writing on WhatsApp ends the AI for this chat. Saved before the send, so it holds even if the send fails.
  if (input.author.type === "human_agent" && conversation.provider === "whatsapp" && conversation.ai_autonomy !== "off") {
    const { error: offErr } = await supabase.from("conversations").update({ ai_autonomy: "off" }).eq("id", input.conversationId).eq("tenant_id", input.tenantId);
    if (offErr) logger.warn({ conversationId: input.conversationId, err: offErr.message }, "sendMessage: could not switch the AI off for this chat");
  }

  const authorUserId = input.author.type === "human_agent" ? input.author.userId : null;
  const aiMetadata = input.author.type === "ai_agent" ? input.author.aiMetadata : null;

  let messageId: string;

  if (input.retryMessageId) {
    // failed → queued, only if still failed (a second click finds nothing and is refused).
    const { data: flipped } = await supabase
      .from("messages")
      .update({ status: "queued", error: null, queued_at: new Date().toISOString() })
      .eq("id", input.retryMessageId)
      .eq("tenant_id", input.tenantId)
      .eq("conversation_id", input.conversationId)
      .eq("direction", "outbound")
      .eq("status", "failed")
      .select("id")
      .maybeSingle();
    if (!flipped) throw new RetryNotAllowedError();
    messageId = (flipped as { id: string }).id;
  } else if (input.fromDraftMessageId) {
    // Flip existing draft row: draft → queued
    const { data: updated, error: updateErr } = await supabase
      .from("messages")
      .update({ status: "queued", author_user_id: authorUserId, queued_at: new Date().toISOString() })
      .eq("id", input.fromDraftMessageId)
      .eq("tenant_id", input.tenantId)
      .eq("conversation_id", input.conversationId)
      .eq("status", "draft")
      .select("id")
      .single();

    if (updateErr || !updated) {
      throw new Error(`Draft message not found or already sent: ${input.fromDraftMessageId}`);
    }
    messageId = (updated as { id: string }).id;
  } else {
    // Insert new outbound row
    const { data: inserted, error: insertErr } = await supabase
      .from("messages")
      .insert({
        tenant_id: input.tenantId,
        conversation_id: input.conversationId,
        channel_id: conversation.channel_id,
        direction: "outbound",
        author_type: input.author.type,
        author_user_id: authorUserId,
        content_text: input.content,
        status: "queued",
        queued_at: new Date().toISOString(),
        ai_metadata: aiMetadata ?? null,
        ...(input.template && { template_category: templateCategory(input.template) }),
      })
      .select("id")
      .single();

    if (insertErr || !inserted) {
      throw new Error(`Failed to insert message: ${insertErr?.message}`);
    }
    messageId = (inserted as { id: string }).id;
  }

  // EDGEX-267: everything between "the row is queued" and the provider call sits in one try/catch, so a throw here
  // (e.g. the counselor-name lookup) leaves a clear "failed" row instead of one stuck on "queued". Safe: nothing was sent yet.
  let channelForAdapter!: InboxChannel;
  let conversationForAdapter!: InboxConversation;
  let senderName: string | undefined;
  let media: OutboundMediaRef | undefined;
  try {
    // Decrypt the channel access token (encrypted at rest since Phase 3a).
    // Fail closed: if the key is missing or the blob is invalid, fail the send rather
    // than sending a garbled token to the provider. Sandbox has no access_token → skipped.
    let plaintextToken: string | null = channel.access_token;
    if (channel.access_token) {
      try {
        plaintextToken = decryptToken(channel.access_token);
      } catch (decryptErr) {
        const errMsg = `Failed to decrypt channel access token: ${decryptErr instanceof Error ? decryptErr.message : String(decryptErr)}`;
        logger.error({ err: decryptErr, channelId: channel.id }, errMsg);
        await supabase
          .from("messages")
          .update({ status: "failed", error: errMsg })
          .eq("id", messageId)
          .eq("tenant_id", input.tenantId);
        return { messageId, providerMessageId: null, status: "failed", error: errMsg };
      }
    }

    channelForAdapter = {
      id: channel.id,
      tenant_id: channel.tenant_id,
      provider: channel.provider as InboxProvider,
      external_account_id: channel.external_account_id,
      display_name: channel.display_name,
      status: channel.status,
      access_token: plaintextToken,
      webhook_verify_token_hash: channel.webhook_verify_token_hash,
      meta: channel.meta,
    };
    conversationForAdapter = {
      id: conversation.id,
      tenant_id: conversation.tenant_id,
      channel_id: conversation.channel_id,
      provider: conversation.provider as InboxProvider,
      external_contact_id: conversation.external_contact_id,
      contact_phone: conversation.contact_phone,
      contact_display_name: conversation.contact_display_name,
      lead_id: conversation.lead_id,
    };

    // Reply AS the person who is replying when the provider supports it (website chat: so the
    // visitor sees that counselor's name). Never blocks the send: any problem falls back to the
    // channel's own credential.
    if (adapter.resolveSenderToken && input.author.type === "human_agent") {
      try {
        const senderToken = await adapter.resolveSenderToken({
          channel: channelForAdapter,
          userId: input.author.userId,
          db: supabase,
        });
        // A new object, so the one handed to the adapter above is never changed behind its back.
        if (senderToken) channelForAdapter = { ...channelForAdapter, access_token: senderToken };
      } catch (err) {
        logger.warn(
          { err, channelId: channel.id, userId: input.author.userId },
          "sendMessage: could not resolve the replying person's identity, using the channel identity"
        );
      }
    }

    // The counselor's first name for the website chat (content_attributes.zk_sender), from their profile. Never blocks the send.
    senderName =
      input.author.type === "human_agent" && conversation.provider === "chatwoot"
        ? (await counselorFirstNameFor(supabase, input.author.userId)) ?? undefined
        : undefined;

    // D4: an attachment must be uploaded to the provider FIRST — Meta hands back a media
    // id only AFTER it has the bytes, and a message can only ever reference an id, never
    // bytes inline. A failure here fails the whole send (there is nothing to send without
    // it) exactly like any other provider delivery failure below.
    if (input.attachment) {
      if (!adapter.uploadMedia) {
        const errMsg = `${conversation.provider} does not support attachments`;
        await markFailed(supabase, input.tenantId, messageId, { error: errMsg });
        return { messageId, providerMessageId: null, status: "failed", error: errMsg };
      }
      try {
        const uploaded = await adapter.uploadMedia(
          channelForAdapter,
          input.attachment.bytes,
          input.attachment.mimeType,
          input.attachment.filename
        );
        media = { type: input.attachment.type, providerMediaId: uploaded.providerMediaId, filename: input.attachment.filename ?? undefined };
      } catch (err) {
        const e = describeSendError(err);
        logger.error({ err, conversationId: input.conversationId }, "sendMessage: attachment upload failed");
        await markFailed(supabase, input.tenantId, messageId, { error: e.stored, attachments: unsentNote(input.attachment) });
        return { messageId, providerMessageId: null, status: "failed", error: e.message, retryable: false };
      }
    }

    mark("prepared");
  } catch (prepErr) {
    const errMsg = "We couldn't send this message because something went wrong before it reached the provider. Nothing was sent. Please try again.";
    logger.error({ err: prepErr, messageId, conversationId: input.conversationId }, "sendMessage: failed before the provider call");
    await markFailed(supabase, input.tenantId, messageId, { error: errMsg });
    return { messageId, providerMessageId: null, status: "failed", error: errMsg, retryable: false };
  }

  // Attempt delivery
  let providerMessageId: string | null = null;
  const finalStatus = "sent";

  try {
    const result = await adapter.sendMessage(
      channelForAdapter,
      conversationForAdapter,
      { text: input.content, template: input.template, media, richBlocks: input.richBlocks, richText: input.richText, aiAuthored: input.author.type === "ai_agent", ask: input.ask, senderName }
    );
    providerMessageId = result.providerMessageId;
    mark("posted");
  } catch (err) {
    const e = describeSendError(err);
    logger.error({ err, conversationId: input.conversationId }, "sendMessage: provider delivery failed");
    const unsent = input.attachment ? unsentNote(input.attachment) : undefined;
    await markFailed(supabase, input.tenantId, messageId, { error: e.stored, ...(unsent && { attachments: unsent }) });
    return { messageId, providerMessageId: null, status: "failed", error: e.message, retryable: unsent ? false : e.retryable };
  }

  // Store our own copy of the attachment too (best-effort — a failure here doesn't
  // undo an already-successful provider send; it just means the thread can't render
  // our own copy and falls back to whatever's in the error marker).
  let storedAttachment: Record<string, unknown> | undefined;
  if (input.attachment) {
    try {
      const ext = input.attachment.filename?.split(".").pop() ?? "bin";
      const path = `${input.tenantId}/inbox/${input.conversationId}/${messageId}-0.${ext}`;
      await getStorageProvider().putBytes(INBOX_MEDIA_BUCKET, path, input.attachment.bytes, input.attachment.mimeType);
      storedAttachment = {
        type: input.attachment.type,
        provider_media_id: media?.providerMediaId,
        bucket: INBOX_MEDIA_BUCKET,
        path,
        filename: input.attachment.filename,
        mime_type: input.attachment.mimeType,
        size: input.attachment.bytes.byteLength,
      };
    } catch (storeErr) {
      logger.warn({ err: storeErr, messageId }, "sendMessage: failed to store our own copy of an outbound attachment (non-fatal)");
      storedAttachment = {
        type: input.attachment.type,
        provider_media_id: media?.providerMediaId,
        filename: input.attachment.filename,
        mime_type: input.attachment.mimeType,
        error: storeErr instanceof Error ? storeErr.message : String(storeErr),
      };
    }
  }

  // Update message to sent + store provider_message_id (+ our own attachment copy, if any), and bump conversation last_message_*.
  // The two writes touch different tables, so they run together.
  const sentPatch = {
    status: finalStatus,
    provider_message_id: providerMessageId,
    ...(storedAttachment && { attachments: [storedAttachment] }),
  };
  const [sentRes] = await Promise.all([
    supabase.from("messages").update(sentPatch).eq("id", messageId).eq("tenant_id", input.tenantId),
    supabase
      .from("conversations")
      .update({
        last_message_at: new Date().toISOString(),
        last_message_preview: messagePreview(input.content, input.attachment ? [input.attachment] : []),
        last_message_direction: "outbound",
      })
      .eq("id", input.conversationId)
      .eq("tenant_id", input.tenantId),
  ]);
  if (sentRes.error) {
    // EDGEX-267: the provider HAS the message. Keep its id: save once more (never send again); if that fails too the sweeper
    // marks the row uncertain, and a late "sent" write or webhook can still correct it.
    logger.error({ messageId, providerMessageId, tenantId: input.tenantId, err: sentRes.error.message }, "sendMessage: could not save 'sent', retrying once");
    const again = await supabase.from("messages").update(sentPatch).eq("id", messageId).eq("tenant_id", input.tenantId);
    if (again.error) {
      logger.error({ messageId, providerMessageId, tenantId: input.tenantId, err: again.error.message }, "sendMessage: could not save 'sent' after a retry");
    }
  }
  mark("finalized");
  logger.info({ conversationId: input.conversationId, provider: conversation.provider, stepsMs: marks }, "sendMessage timing");

  return { messageId, providerMessageId, status: finalStatus };
}
