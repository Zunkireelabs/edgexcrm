// Chatwoot adapter — website chat (a self-hosted Chatwoot sits behind EdgeX; see
// docs/CHATWOOT-WEBSITE-CHAT-BRIEF.md). PHASE 1 = RECEIVE: parse inbound visitor messages
// and verify Chatwoot's signed webhooks. PHASE 2 = SEND: post a counselor's reply into the
// visitor's Chatwoot conversation (text only; the channel's access_token is the Chatwoot
// API token, CHATWOOT_BASE_URL is server config).
//
// Unlike the Meta adapters, the signing secret is PER CHANNEL (each Chatwoot webhook has
// its own), so the interface's env-based verifySignature() cannot apply. The dedicated
// route (src/app/api/webhooks/chatwoot/route.ts) resolves the channel first and then
// calls verifyChatwootSignature() with that channel's secret.
//
// Chatwoot signing (verified against Chatwoot 4.19.1, lib/webhooks/trigger.rb):
//   X-Chatwoot-Timestamp: <unix seconds>
//   X-Chatwoot-Signature: sha256=<hex HMAC-SHA256(secret, "<timestamp>.<raw body>")>

import { createHmac, timingSafeEqual } from "crypto";
import type {
  ChannelAdapter,
  ChannelCapabilities,
  NormalizedInbound,
  SendResult,
  StatusEventResult,
} from "./types";
import { chatwootBaseUrl, chatwootRequest, parseChatwootChannelRef } from "../chatwoot-api";
import { resolveChatwootAgentToken } from "../chatwoot-agents";

/** Reject webhooks whose timestamp is further than this from "now" (replay protection). */
export const CHATWOOT_SIGNATURE_TOLERANCE_SECONDS = 300;

const CAPABILITIES: ChannelCapabilities = {
  // Web chat has no 24h session window and no templates.
  sessionWindowHours: null,
  requiresTemplateOutsideWindow: false,
  supportsTemplates: false,
  supportsHandover: false,
  supportsTypingIndicator: false,
};

export interface VerifyChatwootSignatureInput {
  rawBody: Buffer;
  timestampHeader: string | null;
  signatureHeader: string | null;
  secret: string;
  /** Injectable clock for tests; defaults to Date.now(). */
  nowMs?: number;
}

/** True only when the timestamp is fresh and the HMAC over "<ts>.<body>" matches. Never throws. */
export function verifyChatwootSignature(input: VerifyChatwootSignatureInput): boolean {
  const { rawBody, timestampHeader, signatureHeader, secret } = input;
  if (!secret || !timestampHeader || !signatureHeader) return false;

  const timestampSeconds = Number(timestampHeader);
  if (!Number.isInteger(timestampSeconds)) return false;

  const nowSeconds = Math.floor((input.nowMs ?? Date.now()) / 1000);
  if (Math.abs(nowSeconds - timestampSeconds) > CHATWOOT_SIGNATURE_TOLERANCE_SECONDS) return false;

  const prefix = "sha256=";
  if (!signatureHeader.startsWith(prefix)) return false;
  const providedHex = signatureHeader.slice(prefix.length);

  const expectedHex = createHmac("sha256", secret)
    .update(`${timestampHeader}.`)
    .update(rawBody)
    .digest("hex");

  const provided = Buffer.from(providedHex, "hex");
  const expected = Buffer.from(expectedHex, "hex");
  if (provided.length === 0 || provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

/** What the widget stores on the contact. Phone and email live here, not in Chatwoot's own fields, because Chatwoot merges contacts that share those (EDGEX-297). */
interface ChatwootContactAttributes {
  country?: unknown;
  contact_phone?: unknown;
  contact_email?: unknown;
}

const attr = (a: ChatwootContactAttributes | null | undefined, key: "country" | "contact_phone" | "contact_email", max: number): string | null =>
  typeof a?.[key] === "string" ? nonEmpty((a[key] as string).slice(0, max)) : null;

// The subset of Chatwoot's `message_created` webhook that we read.
interface ChatwootSender {
  id?: number | string;
  name?: string | null;
  email?: string | null;
  phone_number?: string | null;
  custom_attributes?: ChatwootContactAttributes | null;
}

interface ChatwootMessageCreated {
  event?: string;
  id?: number | string;
  content?: string | null;
  message_type?: string;
  private?: boolean;
  created_at?: string | null;
  account?: { id?: number | string };
  inbox?: { id?: number | string };
  sender?: ChatwootSender | null;
}

/** "<chatwoot account id>:<chatwoot inbox id>" — what inbox_channels.external_account_id holds. */
export function chatwootChannelRef(accountId: number | string, inboxId: number | string): string {
  return `${accountId}:${inboxId}`;
}

/**
 * The channel a webhook belongs to, read from ANY Chatwoot event (not only message_created),
 * so the route can find the channel and its secret before it trusts the body. Null when the
 * payload carries no account/inbox id.
 */
export function chatwootChannelRefFromPayload(payload: unknown): string | null {
  const event = payload as ChatwootMessageCreated | null;
  const accountId = event?.account?.id;
  const inboxId = event?.inbox?.id;
  if (accountId == null || inboxId == null) return null;
  return chatwootChannelRef(accountId, inboxId);
}

/** Chatwoot's `contact_updated` webhook: the contact's fields at the top level and NO inbox id, so the channel is found by account id. */
export interface ChatwootContactUpdate {
  accountId: string;
  contactId: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  country: string | null;
}

export function parseChatwootContactUpdated(payload: unknown): ChatwootContactUpdate | null {
  const e = payload as {
    event?: string;
    id?: number | string;
    name?: string | null;
    email?: string | null;
    phone_number?: string | null;
    custom_attributes?: ChatwootContactAttributes | null;
    account?: { id?: number | string };
  } | null;
  if (e?.event !== "contact_updated" || e.id == null || e.account?.id == null) return null;
  const accountId = String(e.account.id);
  if (!/^\d+$/.test(accountId)) return null; // goes into a LIKE pattern
  return {
    accountId,
    contactId: String(e.id),
    name: nonEmpty(e.name),
    email: attr(e.custom_attributes, "contact_email", 200) ?? nonEmpty(e.email),
    phone: attr(e.custom_attributes, "contact_phone", 40) ?? nonEmpty(e.phone_number),
    country: attr(e.custom_attributes, "country", 120),
  };
}

function nonEmpty(value: string | number | null | undefined): string | null {
  // created_at can arrive as epoch seconds (a number) from some Chatwoot versions: never let that crash the webhook
  const trimmed = (typeof value === "number" ? String(value) : value)?.trim();
  return trimmed ? trimmed : null;
}

export const chatwootAdapter: ChannelAdapter = {
  provider: "chatwoot",
  capabilities: CAPABILITIES,

  // Chatwoot has no GET hub-challenge handshake.
  verifyWebhook() {
    return null;
  },

  // Per-channel secret + timestamp: use verifyChatwootSignature() from the route instead.
  verifySignature() {
    return false;
  },

  /**
   * Only a visitor's own, non-private message becomes an inbound record. Chatwoot also fires
   * message_created for its own prompts ("template"), agent replies ("outgoing") and private
   * notes; those are not visitor messages and are ignored here.
   */
  parseInboundEvent(payload): NormalizedInbound[] {
    const event = payload as ChatwootMessageCreated | null;
    if (!event || event.event !== "message_created") return [];
    if (event.message_type !== "incoming" || event.private === true) return [];

    const accountId = event.account?.id;
    const inboxId = event.inbox?.id;
    const senderId = event.sender?.id;
    if (accountId == null || inboxId == null || senderId == null || event.id == null) return [];

    const text = nonEmpty(event.content);
    if (!text) return []; // attachment-only messages are not handled in Phase 1

    return [
      {
        externalContactId: String(senderId),
        // custom attributes first (the widget's way since EDGEX-297); Chatwoot's own fields still count for widgets cached before that
        contactPhone: attr(event.sender?.custom_attributes, "contact_phone", 40) ?? nonEmpty(event.sender?.phone_number),
        contactDisplayName: nonEmpty(event.sender?.name),
        contactEmail: attr(event.sender?.custom_attributes, "contact_email", 200) ?? nonEmpty(event.sender?.email),
        contactCountry: attr(event.sender?.custom_attributes, "country", 120),
        providerMessageId: String(event.id),
        providerTimestamp: nonEmpty(event.created_at),
        contentText: text,
        attachments: [],
        channelRef: chatwootChannelRef(accountId, inboxId),
      },
    ];
  },

  parseStatusEvent(): StatusEventResult[] {
    return [];
  },

  /**
   * Reply AS the counselor, so the visitor sees their name: returns that counselor's own Chatwoot
   * credential (created on first use), or null to send with the channel's shared team identity.
   * See chatwoot-agents.ts. sendMessage() falls back to the team identity if this throws.
   */
  resolveSenderToken({ channel, userId, db }) {
    return resolveChatwootAgentToken({ db, channel, userId });
  },

  /**
   * Post the counselor's reply into the visitor's Chatwoot conversation, so it appears in
   * their website bubble. Throws on any failure: sendMessage() (send-message.ts) catches it
   * and marks the message "failed" with the error, instead of showing a reply that was never
   * delivered. Only plain text for now.
   */
  async sendMessage(channel, conversation, content): Promise<SendResult> {
    if (process.env.INBOX_CHATWOOT_ENABLED !== "true") {
      throw new Error("Website chat is not enabled (INBOX_CHATWOOT_ENABLED is not set)");
    }
    if (content.media) {
      throw new Error("Attachments are not supported for website chat yet");
    }
    const text = content.text?.trim();
    if (!text) throw new Error("Cannot send an empty message");
    if (!channel.access_token) throw new Error("Website chat channel has no Chatwoot API token");

    const baseUrl = chatwootBaseUrl();
    const { accountId, inboxId } = parseChatwootChannelRef(channel.external_account_id);
    const contactId = conversation.external_contact_id;
    if (!/^\d+$/.test(contactId)) throw new Error("Invalid Chatwoot contact id on this conversation");

    const accountUrl = `${baseUrl}/api/v1/accounts/${accountId}`;
    // The conversation the visitor last wrote in is known from the webhook (rememberChatwootConversation), which saves one API call
    // per reply. A remembered id that Chatwoot refuses is dropped and looked up fresh, once.
    const cacheKey = `${accountId}:${inboxId}:${contactId}`;
    const remembered = rememberedConversation(cacheKey);
    let chatwootConversationId = remembered ?? (await findLatestChatwootConversationId(accountUrl, channel.access_token, contactId, inboxId));
    const post = (conversationId: number) =>
      chatwootRequest<{ id?: number | string }>(
      "POST",
      `${accountUrl}/conversations/${conversationId}/messages`,
      channel.access_token as string,
      {
        content: text,
        message_type: "outgoing",
        private: false,
        // Cards for the widget, only when there are some. Chatwoot stores and returns it on the public messages API.
        // zk_ai marks EdgeX's own AI messages so the widget can label them "Admizz AI" (it never guesses from the text);
        // zk_ask makes the widget ask for a detail right under the message.
        ...(content.richBlocks?.length || content.aiAuthored || content.ask || content.senderName
          ? {
              content_attributes: {
                ...(content.richBlocks?.length ? { zk_blocks: content.richBlocks, ...(typeof content.richText === "string" ? { zk_text: content.richText } : {}) } : {}),
                ...(content.aiAuthored ? { zk_ai: true } : {}),
                ...(content.ask ? { zk_ask: content.ask } : {}),
                ...(content.senderName && !content.aiAuthored ? { zk_sender: content.senderName.replace(/[\u0000-\u001f<>]/g, " ").trim().slice(0, 40) } : {}),
              },
            }
          : {}),
      }
    );
    let sent: { id?: number | string };
    try {
      sent = await post(chatwootConversationId);
    } catch (err) {
      if (remembered === null) throw err;
      conversationCache.delete(cacheKey);
      chatwootConversationId = await findLatestChatwootConversationId(accountUrl, channel.access_token, contactId, inboxId);
      sent = await post(chatwootConversationId);
    }
    if (sent.id == null) throw new Error("Chatwoot accepted the message but returned no message id");

    return { providerMessageId: String(sent.id), sentAt: new Date().toISOString() };
  },
};

interface ChatwootContactConversation {
  id: number;
  inbox_id: number;
  last_activity_at?: number;
}

const CONVERSATION_CACHE_TTL_MS = 30 * 60_000;
const CONVERSATION_CACHE_MAX = 5000;
const conversationCache = new Map<string, { id: number; at: number }>();

/** The webhook saw a visitor message in this Chatwoot conversation: replies go there without another lookup. */
export function rememberChatwootConversation(accountId: string | number, inboxId: string | number, contactId: string | number, conversationId: unknown, now = Date.now()): void {
  const id = typeof conversationId === "number" ? conversationId : typeof conversationId === "string" && /^\d+$/.test(conversationId) ? Number(conversationId) : null;
  if (id === null || !Number.isSafeInteger(id)) return;
  const key = `${accountId}:${inboxId}:${contactId}`;
  conversationCache.delete(key);
  conversationCache.set(key, { id, at: now });
  while (conversationCache.size > CONVERSATION_CACHE_MAX) conversationCache.delete(conversationCache.keys().next().value as string);
}

function rememberedConversation(key: string, now = Date.now()): number | null {
  const e = conversationCache.get(key);
  if (!e) return null;
  if (now - e.at > CONVERSATION_CACHE_TTL_MS) {
    conversationCache.delete(key);
    return null;
  }
  return e.id;
}

/** Test helper. */
export function clearChatwootConversationCache(): void {
  conversationCache.clear();
}

/** The visitor's most recently active conversation in THIS inbox (a contact can have several). */
async function findLatestChatwootConversationId(
  accountUrl: string,
  apiToken: string,
  contactId: string,
  inboxId: string
): Promise<number> {
  const result = await chatwootRequest<{ payload?: ChatwootContactConversation[] }>(
    "GET",
    `${accountUrl}/contacts/${contactId}/conversations`,
    apiToken
  );
  const inThisInbox = (result.payload ?? []).filter((c) => String(c.inbox_id) === inboxId);
  if (inThisInbox.length === 0) throw new Error("No Chatwoot conversation found for this visitor");
  inThisInbox.sort((a, b) => (b.last_activity_at ?? 0) - (a.last_activity_at ?? 0));
  return inThisInbox[0].id;
}
