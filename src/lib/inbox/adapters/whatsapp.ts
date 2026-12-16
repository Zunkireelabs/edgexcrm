// WhatsApp Cloud API adapter — BUILT but FLAG-DISABLED.
// Activate by setting INBOX_WHATSAPP_ENABLED=true in env.
// Flipping the flag is the only change needed to go live (the seam already holds).
//
// Ships with the 24h-session-window guard so that business rule lands before
// WhatsApp is even enabled.

import { createHmac, timingSafeEqual } from "crypto";
import { GRAPH_API_BASE } from "../graph-api";
import { logger } from "@/lib/logger";
import { MetaSendError, explainMetaError } from "../meta-errors";
import type {
  ChannelAdapter,
  ChannelCapabilities,
  InboundMediaDescriptor,
  InteractiveReply,
  NormalizedInbound,
  StatusEventResult,
  SendResult,
  TemplateContent,
} from "./types";

// EDGEX-275: a sender whose phone number Meta leaves out of the webhook (WhatsApp usernames) is known only by a
// business-scoped user ID, "<2-letter country>.<alphanumerics>". Meta takes that in `recipient`; phone numbers go in `to`.
// https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids
type WAAddressee = { to: string } | { recipient: string };
const addressee = (contactId: string): WAAddressee =>
  /^[A-Z]{2}\./.test(contactId) ? { recipient: contactId } : { to: contactId };

// Meta's actual template-message wire format (Cloud API `messages` endpoint,
// type: "template"). Distinct from TemplateContent (our own input shape) —
// this is what that input gets translated INTO for the provider call.
type WATemplatePayload = WAAddressee & {
  messaging_product: "whatsapp";
  recipient_type: "individual";
  type: "template";
  template: {
    name: string;
    language: { code: string };
    components?: {
      type: string;
      parameters: { type: string; text: string }[];
    }[];
  };
};

function buildTemplatePayload(to: string, template: TemplateContent): WATemplatePayload {
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    ...addressee(to),
    type: "template",
    template: {
      name: template.name,
      language: { code: template.languageCode },
      components: template.components?.map((c) => ({
        type: c.type,
        parameters: c.parameters.map((p) => ({ type: p.type, text: p.text })),
      })),
    },
  };
}

type WAMediaSendPayload = WAAddressee & {
  messaging_product: "whatsapp";
  recipient_type: "individual";
  type: "image" | "document" | "audio" | "video";
  image?: { id: string; caption?: string };
  document?: { id: string; caption?: string; filename?: string };
  audio?: { id: string };
  video?: { id: string; caption?: string };
};

function buildMediaPayload(to: string, media: { type: WAMediaSendPayload["type"]; providerMediaId: string; filename?: string }, caption: string): WAMediaSendPayload {
  const base = { messaging_product: "whatsapp" as const, recipient_type: "individual" as const, ...addressee(to), type: media.type };
  switch (media.type) {
    case "document":
      return { ...base, document: { id: media.providerMediaId, caption: caption || undefined, filename: media.filename } };
    case "audio":
      // WhatsApp audio messages carry no caption field at all.
      return { ...base, audio: { id: media.providerMediaId } };
    case "video":
      return { ...base, video: { id: media.providerMediaId, caption: caption || undefined } };
    case "image":
    default:
      return { ...base, image: { id: media.providerMediaId, caption: caption || undefined } };
  }
}

const CAPABILITIES: ChannelCapabilities = {
  sessionWindowHours: 24,
  requiresTemplateOutsideWindow: true,
  supportsTemplates: true,
  supportsHandover: false,
  supportsTypingIndicator: true,
};

// WhatsApp Cloud API inbound payload shapes (simplified)
interface WAContact {
  profile?: { name?: string };
  wa_id?: string; // the phone number; omitted when Meta can't share it
  user_id?: string; // BSUID
}
// Meta's media object shape is identical across image/document/audio/video/sticker —
// only `caption` and `filename` are type-specific (caption: image/document/video only;
// filename: document only). Modeling one shape and reading the fields that apply keeps
// this simple instead of four near-duplicate interfaces.
interface WAMediaObject {
  id: string;
  mime_type: string;
  sha256?: string;
  caption?: string;
  filename?: string;
}
interface WAMessage {
  id: string;
  from?: string; // the phone number; omitted when Meta can't share it
  from_user_id?: string; // BSUID
  timestamp: string;
  text?: { body?: string };
  image?: WAMediaObject;
  document?: WAMediaObject;
  audio?: WAMediaObject;
  video?: WAMediaObject;
  sticker?: WAMediaObject;
  /** A tap on an interactive (session) message. */
  interactive?: {
    type?: string;
    button_reply?: { id?: string; title?: string };
    list_reply?: { id?: string; title?: string; description?: string };
  };
  /** A tap on a template's quick-reply button. */
  button?: { payload?: string; text?: string };
  type: string;
}

const MEDIA_FIELDS = ["image", "document", "audio", "video", "sticker"] as const;

function extractMedia(msg: WAMessage): { attachments: InboundMediaDescriptor[]; caption: string | null } {
  const attachments: InboundMediaDescriptor[] = [];
  let caption: string | null = null;

  for (const field of MEDIA_FIELDS) {
    const media = msg[field];
    if (!media) continue;
    attachments.push({
      type: field,
      providerMediaId: media.id,
      mimeType: media.mime_type ?? null,
      filename: media.filename ?? null,
    });
    if (media.caption) caption = media.caption;
  }

  return { attachments, caption };
}

function extractInteractive(msg: WAMessage): InteractiveReply | null {
  const { button_reply: button, list_reply: list } = msg.interactive ?? {};
  if (button) return { kind: "button", id: button.id ?? null, title: button.title ?? null };
  if (list) return { kind: "list", id: list.id ?? null, title: list.title ?? null, description: list.description ?? null };
  if (msg.button) return { kind: "button", id: msg.button.payload ?? null, title: msg.button.text ?? null };
  return null;
}

const UNREADABLE_LABELS: Record<string, string> = { location: "Location", contacts: "Contact card" };

interface WAStatus {
  id: string;
  status: string;
  timestamp: string;
  errors?: { code?: number; title?: string }[];
}
interface WAValue {
  contacts?: WAContact[];
  messages?: WAMessage[];
  statuses?: WAStatus[];
  metadata?: { phone_number_id?: string };
}
interface WAChange {
  value?: WAValue;
}
interface WAEntry {
  changes?: WAChange[];
}
interface WAPayload {
  entry?: WAEntry[];
}

const UNREACHABLE = "Couldn't reach WhatsApp. The message may or may not have been sent; check before resending.";

// A call to Meta that never answers must not hold a reply (or a chat) forever. Uploads carry up to 20 MB, so they get longer.
const META_TIMEOUT_MS = 20_000;
const META_UPLOAD_TIMEOUT_MS = 90_000;

// fetch() that throws (network, timeout) becomes a MetaSendError the send path can explain.
async function metaFetch(url: string, init: RequestInit, timeoutMs = META_TIMEOUT_MS): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (err) {
    logger.warn({ err, url }, "whatsapp: request to Meta did not complete");
    throw new MetaSendError({ code: null, message: UNREACHABLE, retryable: false });
  }
}

// A non-ok Meta answer → MetaSendError with the plain-English reason. The raw body is logged (never the token).
async function throwMetaError(res: Response, what: string): Promise<never> {
  const raw = await res.text().catch(() => "");
  logger.warn({ httpStatus: res.status, body: raw }, `whatsapp: ${what} failed`);
  throw new MetaSendError(explainMetaError(res.status, raw));
}

const NOT_ENABLED = "WhatsApp channel is built but not yet enabled (INBOX_WHATSAPP_ENABLED is not set)";

export const whatsappAdapter: ChannelAdapter = {
  provider: "whatsapp",
  capabilities: CAPABILITIES,

  verifyWebhook(params) {
    if (!process.env.INBOX_WHATSAPP_ENABLED) throw new Error(NOT_ENABLED);
    const mode = params["hub.mode"];
    const token = params["hub.verify_token"];
    const challenge = params["hub.challenge"];
    const configToken = process.env.META_WEBHOOK_VERIFY_TOKEN;

    if (mode !== "subscribe" || !token || !challenge || !configToken) return null;
    if (token !== configToken) return null;
    return challenge;
  },

  verifySignature(rawBody, sigHeader) {
    if (!process.env.INBOX_WHATSAPP_ENABLED) return false;
    const appSecret = process.env.META_APP_SECRET;
    if (!appSecret || !sigHeader) return false;

    const prefix = "sha256=";
    if (!sigHeader.startsWith(prefix)) return false;
    const provided = sigHeader.slice(prefix.length);
    const expected = createHmac("sha256", appSecret).update(rawBody).digest("hex");

    try {
      const a = Buffer.from(provided, "hex");
      const b = Buffer.from(expected, "hex");
      if (a.length !== b.length) return false;
      return timingSafeEqual(a, b);
    } catch {
      return false;
    }
  },

  parseInboundEvent(payload) {
    if (!process.env.INBOX_WHATSAPP_ENABLED) return [];

    const p = payload as WAPayload;
    const results: NormalizedInbound[] = [];

    for (const entry of p?.entry ?? []) {
      for (const change of entry?.changes ?? []) {
        const value = change?.value;
        if (!value?.messages) continue;

        const contactMap: Record<string, WAContact> = {};
        for (const c of value.contacts ?? []) {
          if (c.wa_id) contactMap[c.wa_id] = c;
          if (c.user_id) contactMap[c.user_id] = c;
        }

        const channelRef = value.metadata?.phone_number_id ?? "";

        for (const msg of value.messages) {
          const contact = contactMap[msg.from ?? msg.from_user_id ?? ""];
          const { attachments, caption } = extractMedia(msg);
          let interactiveReply = extractInteractive(msg);
          let contentText = msg.text?.body ?? caption ?? interactiveReply?.title ?? interactiveReply?.id ?? null;
          // Staff see a label instead of an empty bubble, and the kind travels with it, so a student who types "Location" is still text.
          if (!contentText && !interactiveReply && attachments.length === 0 && msg.type && msg.type !== "reaction" && msg.type !== "text") {
            contentText = UNREADABLE_LABELS[msg.type] ?? "Message type not supported";
            interactiveReply = { kind: "unreadable", id: null, title: null };
          }
          // Phone first, so chats stored under a phone number keep matching; the BSUID only when there is no phone.
          const phone = msg.from || contact?.wa_id;
          const senderId = phone || msg.from_user_id || contact?.user_id || "";
          if (!senderId) {
            // Key NAMES only (never values): enough to see Meta's new shape from one log line.
            logger.warn(
              { channelRef, messageKeys: Object.keys(msg), contactKeys: Object.keys(value.contacts?.[0] ?? {}) },
              "whatsapp: inbound message has no sender id"
            );
          }
          results.push({
            externalContactId: senderId,
            contactPhone: phone ? `+${phone}` : null,
            contactDisplayName: contact?.profile?.name ?? null,
            contactBsuid: msg.from_user_id || contact?.user_id || null,
            providerMessageId: msg.id,
            providerTimestamp: new Date(parseInt(msg.timestamp, 10) * 1000).toISOString(),
            contentText,
            attachments,
            ...(interactiveReply && { interactiveReply }),
            channelRef,
          });
        }
      }
    }

    return results;
  },

  parseStatusEvent(payload): StatusEventResult[] {
    if (!process.env.INBOX_WHATSAPP_ENABLED) return [];

    const p = payload as WAPayload;
    const results: StatusEventResult[] = [];

    for (const entry of p?.entry ?? []) {
      for (const change of entry?.changes ?? []) {
        const statuses = change?.value?.statuses;
        if (!statuses) continue;
        const channelRef = change?.value?.metadata?.phone_number_id ?? "";
        for (const s of statuses) {
          if (s.status !== "delivered" && s.status !== "read" && s.status !== "failed") continue;
          const result: StatusEventResult = {
            providerMessageId: s.id,
            status: s.status,
            timestamp: s.timestamp
              ? new Date(parseInt(s.timestamp, 10) * 1000).toISOString()
              : null,
            channelRef,
          };
          if (s.status === "failed") {
            result.errorCode = typeof s.errors?.[0]?.code === "number" ? s.errors[0].code : null;
            result.errorMessage = s.errors?.[0]?.title ?? null;
          }
          results.push(result);
        }
      }
    }

    return results;
  },

  async sendMessage(channel, conversation, content): Promise<SendResult> {
    if (!process.env.INBOX_WHATSAPP_ENABLED) {
      throw new Error(NOT_ENABLED);
    }

    const token = channel.access_token;
    if (!token) throw new Error("WhatsApp channel missing access_token");

    const url = `${GRAPH_API_BASE}/${channel.external_account_id}/messages`;
    // A template is required outside the 24h session window (enforced by the
    // caller, send-message.ts) and optional-but-valid inside it — either way,
    // if one was supplied, send it as a template rather than free text. Meta
    // rejects a template name/language it hasn't approved, so a bad name here
    // surfaces as a normal !res.ok failure below, same as any other send error.
    // Precedence: template > media > plain text. A media reference means the caller
    // already uploaded bytes via uploadMedia() below and holds Meta's own media id —
    // `content.text`, if present, rides along as the media's caption.
    const body = content.template
      ? buildTemplatePayload(conversation.external_contact_id, content.template)
      : content.media
        ? buildMediaPayload(conversation.external_contact_id, content.media, content.text)
        : {
            messaging_product: "whatsapp",
            recipient_type: "individual",
            ...addressee(conversation.external_contact_id),
            type: "text",
            text: { body: content.text },
          };

    const res = await metaFetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });

    if (!res.ok) await throwMetaError(res, "send");

    const data = (await res.json()) as { messages?: { id?: string }[] };
    return {
      providerMessageId: data.messages?.[0]?.id ?? null,
      sentAt: new Date().toISOString(),
    };
  },

  // Outbound mirror of the inbound media flow: Meta requires bytes to be uploaded to
  // its own /media endpoint FIRST, which hands back a media id — only then can a
  // message reference it. multipart/form-data per Meta's Cloud API media-upload spec.
  async uploadMedia(channel, bytes, mimeType, filename): Promise<{ providerMediaId: string }> {
    if (!process.env.INBOX_WHATSAPP_ENABLED) throw new Error(NOT_ENABLED);
    const token = channel.access_token;
    if (!token) throw new Error("WhatsApp channel missing access_token");

    const form = new FormData();
    form.append("messaging_product", "whatsapp");
    form.append("file", new Blob([bytes as unknown as BlobPart], { type: mimeType }), filename ?? "upload");

    const res = await metaFetch(`${GRAPH_API_BASE}/${channel.external_account_id}/media`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    }, META_UPLOAD_TIMEOUT_MS);

    if (!res.ok) await throwMetaError(res, "media upload");

    const data = (await res.json()) as { id?: string };
    if (!data.id) throw new Error("WhatsApp media upload response had no id");
    return { providerMediaId: data.id };
  },

  // Blue ticks for the student. Best-effort: never throws, a failure is only logged.
  async markRead(channel, providerMessageId): Promise<void> {
    try {
      if (!process.env.INBOX_WHATSAPP_ENABLED || !channel.access_token) return;
      const res = await fetch(`${GRAPH_API_BASE}/${channel.external_account_id}/messages`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${channel.access_token}` },
        body: JSON.stringify({ messaging_product: "whatsapp", status: "read", message_id: providerMessageId }),
      });
      if (!res.ok) {
        logger.warn({ httpStatus: res.status, body: await res.text().catch(() => "") }, "whatsapp: mark-read failed");
      }
    } catch (err) {
      logger.warn({ err }, "whatsapp: mark-read failed");
    }
  },
};
