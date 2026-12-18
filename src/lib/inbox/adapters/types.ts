// Channel adapter contract — every provider implements this interface.
// The send/receive code never branches on provider name; it reads capability flags instead.

export type InboxProvider = 'whatsapp' | 'messenger' | 'instagram' | 'sandbox' | 'email' | 'chatwoot';

export interface ChannelCapabilities {
  /** Hours the session window stays open after last customer message (24 for WhatsApp) */
  sessionWindowHours: number | null;
  /** Whether sending outside the window requires a pre-approved template */
  requiresTemplateOutsideWindow: boolean;
  supportsTemplates: boolean;
  supportsHandover: boolean;
  supportsTypingIndicator: boolean;
}

export interface InboxChannel {
  id: string;
  tenant_id: string;
  provider: InboxProvider;
  external_account_id: string;
  display_name: string;
  status: string;
  access_token: string | null;
  webhook_verify_token_hash: string | null;
  meta: Record<string, unknown>;
}

export interface InboxConversation {
  id: string;
  tenant_id: string;
  channel_id: string;
  provider: InboxProvider;
  external_contact_id: string;
  contact_phone: string | null;
  contact_display_name: string | null;
  lead_id: string | null;
}

/**
 * What the adapter can tell us about an inbound attachment from the webhook payload
 * ALONE — no network calls. Meta sends a media ID, never bytes or a durable URL;
 * resolving/downloading/persisting those bytes happens later, during inbound
 * processing (process-inbound.ts), never in the adapter (parsing stays pure).
 */
export interface InboundMediaDescriptor {
  type: "image" | "document" | "audio" | "video" | "sticker";
  providerMediaId: string;
  mimeType: string | null;
  /** Only ever present for `document` — WhatsApp doesn't send one for other types. */
  filename: string | null;
}

/** What the person picked on a button or list message. `id` is the value the sender gave that choice. */
export interface InteractiveReply {
  /** "unreadable" is not a choice: a location, contact card or other type with nothing to read. `contentText` is then our label for it. */
  kind: "button" | "list" | "unreadable";
  id: string | null;
  title: string | null;
  description?: string | null;
}

export interface NormalizedInbound {
  /** Stable external identifier for the sender (WA-ID / PSID / IGSID) */
  externalContactId: string;
  /** E.164-ish phone number if available (WhatsApp omits it for some username users; others may not have it) */
  contactPhone: string | null;
  /** Display name from provider (may be absent) */
  contactDisplayName: string | null;
  /** WhatsApp business-scoped user ID, sent alongside the phone when Meta has one (EDGEX-276). Lets one person stay one chat. */
  contactBsuid?: string | null;
  /** Email the visitor gave, when the provider has one (web chat). Optional so existing adapters are unchanged. */
  contactEmail?: string | null;
  /** What the website-chat visitor typed as their country (a contact custom attribute); absent elsewhere. */
  contactCountry?: string | null;
  /** External message ID for idempotency */
  providerMessageId: string;
  /** ISO timestamp from provider (may be absent) */
  providerTimestamp: string | null;
  /** Plain-text body, OR a media message's caption — a captioned photo is never a blank bubble */
  contentText: string | null;
  /** Media descriptors parsed from the payload; empty for a plain text message */
  attachments: InboundMediaDescriptor[];
  /** Set when the message is a tap on a button or list; `contentText` then holds the choice's title. */
  interactiveReply?: InteractiveReply | null;
  /** Provider account id the message arrived on (phone_number_id for WA, page id for Messenger).
   *  Used by the Meta webhook to map the payload to the correct inbox_channels row. */
  channelRef: string;
}

export interface StatusEventResult {
  providerMessageId: string;
  /** Forward-only (delivered < read); 'failed' applies unless already read. */
  status: 'delivered' | 'read' | 'failed';
  timestamp: string | null;
  /** Provider account the status came in on (WhatsApp phone_number_id): scopes the message lookup to one channel. */
  channelRef?: string;
  /** For 'failed': Meta's errors[0].code / .title. */
  errorCode?: number | null;
  errorMessage?: string | null;
}

/** One variable substitution inside a template component (Meta's template-parameter shape). */
export interface TemplateParameter {
  type: "text";
  text: string;
}

/** One templated section (header/body/button) — mirrors Meta's `components[]` shape. */
export interface TemplateComponent {
  type: "header" | "body" | "button";
  parameters: TemplateParameter[];
}

/**
 * A pre-approved, provider-specific message template to send instead of free text.
 * `name` and `languageCode` must match an ALREADY-APPROVED template on the provider's
 * side (Meta rejects anything else) — this type carries no opinion about which
 * templates exist; that's decided once Business Verification + template approval
 * (Track A) actually produces real, named templates.
 */
export interface TemplateContent {
  name: string;
  languageCode: string;
  /** Meta's category (UTILITY, MARKETING...). Not sent to Meta; sendMessage() uses it for the marketing opt-out check. */
  category?: string;
  components?: TemplateComponent[];
}

/** An outbound attachment that has ALREADY been uploaded to the provider (see
 *  ChannelAdapter.uploadMedia) — this carries the provider's own media id, never bytes. */
export interface OutboundMediaRef {
  type: "image" | "document" | "audio" | "video";
  providerMediaId: string;
  filename?: string;
}

export interface SendMessageContent {
  text: string;
  /**
   * Pre-approved template payload. Required by WhatsApp to send outside the
   * 24h session window (requiresTemplateOutsideWindow); optional inside it.
   * Providers without supportsTemplates ignore this field entirely.
   */
  template?: TemplateContent;
  /** An already-uploaded media reference to send instead of/alongside free text.
   *  `text`, when present, is sent as the media's caption. */
  media?: OutboundMediaRef;
  /**
   * Cards for a widget that can draw them (website chat via Chatwoot only). Already whitelisted and shrunk by the AI reply
   * code; never stored in EdgeX. Every other adapter ignores this field.
   */
  richBlocks?: unknown[];
  /** With richBlocks: the answer's own words without the cards' fallback lines, so the widget does not say everything twice. */
  richText?: string;
  /** The message was written by EdgeX's AI (answers and its automatic messages). The website chat labels it "Admizz AI". */
  aiAuthored?: boolean;
  /** First name of the counselor who wrote the message (plain text, max 40). The website chat shows it; never a name guessed from the provider. */
  senderName?: string;
  /** Ask the visitor for this detail right under the message (the widget shows the question). */
  ask?: WidgetAsk;
}

export interface SendResult {
  /** Provider-assigned message ID; null if send is a no-op (e.g. sandbox echo) */
  providerMessageId: string | null;
  /** ISO timestamp of send */
  sentAt: string;
}

export interface ChannelAdapter {
  readonly provider: InboxProvider;
  readonly capabilities: ChannelCapabilities;

  /**
   * Verify the GET hub-challenge handshake.
   * Returns the `hub.challenge` string if valid, null if invalid.
   */
  verifyWebhook(
    params: Record<string, string>,
    channelVerifyTokenHash: string | null
  ): string | null;

  /**
   * Verify HMAC signature on a raw POST body.
   * Returns true if signature is valid.
   */
  verifySignature(rawBody: Buffer, sigHeader: string | null): boolean;

  /**
   * Parse a raw provider payload into normalized inbound message records.
   * Returns an empty array for non-message events (delivery receipts, read marks).
   */
  parseInboundEvent(payload: unknown): NormalizedInbound[];

  /**
   * Parse a raw provider payload into delivery/read status update records.
   * Returns an empty array if the payload carries no status events (message events, etc.).
   * WhatsApp posts value.statuses[]; sandbox and stub adapters return [].
   */
  parseStatusEvent(payload: unknown): StatusEventResult[];

  /**
   * Send a message via the provider.
   * Must never throw — wrap provider errors as SendResult with providerMessageId=null.
   */
  sendMessage(
    channel: InboxChannel,
    conversation: InboxConversation,
    content: SendMessageContent
  ): Promise<SendResult>;

  /**
   * Upload raw bytes to the provider so they can be referenced by a later sendMessage
   * media send (Meta never accepts bytes inline — media must be uploaded first and
   * referenced by the id it hands back). Optional: only providers with
   * capabilities.supportsTemplates-adjacent media support implement this; others omit it.
   */
  uploadMedia?(
    channel: InboxChannel,
    bytes: Uint8Array,
    mimeType: string,
    filename: string | null
  ): Promise<{ providerMediaId: string }>;

  /** Optional: tell the provider the customer's message was read (blue ticks). Must never throw. */
  markRead?(channel: InboxChannel, providerMessageId: string): Promise<void>;

  /**
   * Optional: the provider credential to send with when a specific EdgeX person is replying, so
   * the customer sees THAT person (website chat shows the sender's name). `channel.access_token`
   * is the channel's own (decrypted) credential. Return null to keep using it. May throw:
   * sendMessage() catches that and falls back to the channel's credential, so a reply is never
   * blocked by this. Only called for human replies.
   */
  resolveSenderToken?(args: {
    channel: InboxChannel;
    userId: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    db: import("@supabase/supabase-js").SupabaseClient<any>;
  }): Promise<string | null>;
}

/** What the widget can be told to ask under a message: the WhatsApp number (call-back), or the details a hand-off still needs. */
export type WidgetAsk = "whatsapp" | "name" | "phone" | "name_phone";
