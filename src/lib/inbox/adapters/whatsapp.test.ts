import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { whatsappAdapter } from "./whatsapp";
import type { InboxChannel, InboxConversation } from "./types";

function mockFetchOnce(body: unknown, status = 200) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const CHANNEL: InboxChannel = {
  id: "channel-1",
  tenant_id: "tenant-1",
  provider: "whatsapp",
  external_account_id: "1143343632197234",
  display_name: "Test WA",
  status: "connected",
  access_token: "test-token",
  webhook_verify_token_hash: null,
  meta: {},
};

const CONVERSATION: InboxConversation = {
  id: "conv-1",
  tenant_id: "tenant-1",
  channel_id: "channel-1",
  provider: "whatsapp",
  external_contact_id: "9779818000000",
  contact_phone: "+9779818000000",
  contact_display_name: "Test Contact",
  lead_id: null,
};

describe("whatsappAdapter.sendMessage — template vs free-text branching", () => {
  beforeEach(() => {
    process.env.INBOX_WHATSAPP_ENABLED = "true";
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete process.env.INBOX_WHATSAPP_ENABLED;
  });

  it("sends a plain text payload when no template is provided (unchanged existing behavior)", async () => {
    const fetchMock = mockFetchOnce({ messages: [{ id: "wamid.text123" }] });

    const result = await whatsappAdapter.sendMessage(CHANNEL, CONVERSATION, { text: "Hi there" });

    expect(result.providerMessageId).toBe("wamid.text123");
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.type).toBe("text");
    expect(body.text).toEqual({ body: "Hi there" });
  });

  it("sends a template payload (type: template) when a template is provided, translating our TemplateContent shape into Meta's wire format", async () => {
    const fetchMock = mockFetchOnce({ messages: [{ id: "wamid.tpl456" }] });

    const result = await whatsappAdapter.sendMessage(CHANNEL, CONVERSATION, {
      text: "Hi Anita, your application is ready to review.",
      template: {
        name: "application_ready_v1",
        languageCode: "en_US",
        components: [
          {
            type: "body",
            parameters: [{ type: "text", text: "Anita" }],
          },
        ],
      },
    });

    expect(result.providerMessageId).toBe("wamid.tpl456");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    // EDGEX-264: v19.0 expired; pinned to v27.0 (intentional change).
    expect(url).toBe("https://graph.facebook.com/v27.0/1143343632197234/messages");
    const body = JSON.parse(init.body as string);
    expect(body.type).toBe("template");
    expect(body.to).toBe("9779818000000");
    expect(body.template).toEqual({
      name: "application_ready_v1",
      language: { code: "en_US" },
      components: [{ type: "body", parameters: [{ type: "text", text: "Anita" }] }],
    });
    // The free-text `text` field must never appear alongside a template send —
    // Meta's API rejects a payload carrying both.
    expect(body.text).toBeUndefined();
  });

  it("sends a template with no components (header/body-only template needing no variables)", async () => {
    const fetchMock = mockFetchOnce({ messages: [{ id: "wamid.tpl789" }] });

    await whatsappAdapter.sendMessage(CHANNEL, CONVERSATION, {
      text: "Reminder: your class starts tomorrow.",
      template: { name: "class_reminder_v1", languageCode: "en_US" },
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const body = JSON.parse(init.body as string);
    expect(body.template).toEqual({ name: "class_reminder_v1", language: { code: "en_US" }, components: undefined });
  });

  it("still throws (not silently no-ops) when Meta rejects an unapproved/misnamed template", async () => {
    mockFetchOnce({ error: { message: "Template name does not exist in the translation" } }, 400);

    await expect(
      whatsappAdapter.sendMessage(CHANNEL, CONVERSATION, {
        text: "test",
        template: { name: "not_a_real_template", languageCode: "en_US" },
      })
    ).rejects.toMatchObject({
      // EDGEX-264: a MetaSendError in plain words (no code in this body → Meta's own message), not "WhatsApp send failed (400)".
      name: "MetaSendError",
      code: null,
      retryable: false,
      message: "Template name does not exist in the translation",
    });
  });
});

describe("whatsappAdapter — send/upload errors (EDGEX-264)", () => {
  beforeEach(() => {
    process.env.INBOX_WHATSAPP_ENABLED = "true";
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete process.env.INBOX_WHATSAPP_ENABLED;
  });

  it("400 with a Meta code → MetaSendError with that code, its plain reason and retryable=false", async () => {
    mockFetchOnce({ error: { code: 131047, message: "Re-engagement message" } }, 400);
    await expect(whatsappAdapter.sendMessage(CHANNEL, CONVERSATION, { text: "hi" })).rejects.toMatchObject({
      name: "MetaSendError",
      code: 131047,
      retryable: false,
      message: expect.stringMatching(/More than 24 hours/),
    });
  });

  it("500 with no code → retryable temporary problem", async () => {
    mockFetchOnce("<html>oops</html>", 500);
    await expect(whatsappAdapter.sendMessage(CHANNEL, CONVERSATION, { text: "hi" })).rejects.toMatchObject({
      code: null,
      retryable: true,
      message: "WhatsApp had a temporary problem. Retry in a moment.",
    });
  });

  it("a rate-limit code (130429) is retryable", async () => {
    mockFetchOnce({ error: { code: 130429, message: "Rate limit hit" } }, 400);
    await expect(whatsappAdapter.sendMessage(CHANNEL, CONVERSATION, { text: "hi" })).rejects.toMatchObject({ code: 130429, retryable: true });
  });

  it("fetch itself throwing (network/timeout) → MetaSendError code null, never retryable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("fetch failed")));
    await expect(whatsappAdapter.sendMessage(CHANNEL, CONVERSATION, { text: "hi" })).rejects.toMatchObject({
      name: "MetaSendError",
      code: null,
      retryable: false,
      message: expect.stringMatching(/Couldn't reach WhatsApp/),
    });
  });

  it("uploadMedia failure → MetaSendError too", async () => {
    mockFetchOnce({ error: { code: 131053, message: "Media upload error" } }, 400);
    await expect(
      whatsappAdapter.uploadMedia!(CHANNEL, new Uint8Array([1]), "image/jpeg", "a.jpg")
    ).rejects.toMatchObject({ name: "MetaSendError", code: 131053, retryable: false });
  });

  it("the token never appears in what is logged", async () => {
    const { logger } = await import("@/lib/logger");
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined as never);
    mockFetchOnce({ error: { code: 190, message: "Invalid OAuth access token" } }, 401);
    await expect(whatsappAdapter.sendMessage(CHANNEL, CONVERSATION, { text: "hi" })).rejects.toBeTruthy();
    expect(JSON.stringify(warn.mock.calls)).not.toContain("test-token");
  });
});

describe("whatsappAdapter.markRead (EDGEX-264)", () => {
  beforeEach(() => {
    process.env.INBOX_WHATSAPP_ENABLED = "true";
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete process.env.INBOX_WHATSAPP_ENABLED;
  });

  it("posts Meta's read-receipt payload to the channel's messages endpoint", async () => {
    const fetchMock = mockFetchOnce({ success: true });
    await whatsappAdapter.markRead!(CHANNEL, "wamid.in1");
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("https://graph.facebook.com/v27.0/1143343632197234/messages");
    expect(JSON.parse(init.body as string)).toEqual({ messaging_product: "whatsapp", status: "read", message_id: "wamid.in1" });
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer test-token");
  });

  it("swallows errors: a non-ok answer or a thrown fetch never throws", async () => {
    mockFetchOnce({ error: { code: 100 } }, 400);
    await expect(whatsappAdapter.markRead!(CHANNEL, "wamid.in1")).resolves.toBeUndefined();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("down")));
    await expect(whatsappAdapter.markRead!(CHANNEL, "wamid.in1")).resolves.toBeUndefined();
  });
});

describe("whatsappAdapter.parseStatusEvent (EDGEX-264)", () => {
  beforeEach(() => {
    process.env.INBOX_WHATSAPP_ENABLED = "true";
  });
  afterEach(() => {
    delete process.env.INBOX_WHATSAPP_ENABLED;
  });

  const payload = (statuses: Record<string, unknown>[]) => ({
    entry: [{ changes: [{ value: { metadata: { phone_number_id: "phone-1" }, statuses } }] }],
  });

  it("parses failed with errors[0].code/title and the channelRef", () => {
    const [r] = whatsappAdapter.parseStatusEvent(
      payload([{ id: "wamid.1", status: "failed", timestamp: "1700000000", errors: [{ code: 131026, title: "Message undeliverable" }] }])
    );
    expect(r).toEqual({
      providerMessageId: "wamid.1",
      status: "failed",
      timestamp: new Date(1700000000 * 1000).toISOString(),
      channelRef: "phone-1",
      errorCode: 131026,
      errorMessage: "Message undeliverable",
    });
  });

  it("still parses delivered and read (with channelRef), and ignores sent", () => {
    const rs = whatsappAdapter.parseStatusEvent(
      payload([
        { id: "a", status: "sent", timestamp: "1700000000" },
        { id: "b", status: "delivered", timestamp: "1700000001" },
        { id: "c", status: "read", timestamp: "1700000002" },
      ])
    );
    expect(rs.map((r) => [r.providerMessageId, r.status, r.channelRef])).toEqual([
      ["b", "delivered", "phone-1"],
      ["c", "read", "phone-1"],
    ]);
    expect(rs[0].errorCode).toBeUndefined();
  });
});

// S2-A (docs/WHATSAPP-GOLIVE-SONNET-BRIEF.md / docs/INBOX-ATTACHMENTS-BRIEF.md D1):
// before this, parseInboundEvent hardcoded attachments: [] and only ever read
// msg.text?.body — a student's passport scan arrived with null text and no
// attachment, i.e. silent data loss. Parsing stays pure here: no network calls,
// just describing what the webhook payload says arrived.
describe("whatsappAdapter.parseInboundEvent — media descriptors (D1)", () => {
  beforeEach(() => {
    process.env.INBOX_WHATSAPP_ENABLED = "true";
  });
  afterEach(() => {
    delete process.env.INBOX_WHATSAPP_ENABLED;
  });

  function entryWith(message: Record<string, unknown>) {
    return {
      entry: [
        {
          changes: [
            {
              value: {
                metadata: { phone_number_id: "phone-1" },
                contacts: [{ wa_id: "9779800000001", profile: { name: "Test Student" } }],
                messages: [{ from: "9779800000001", timestamp: "1700000000", id: "wamid.media1", ...message }],
              },
            },
          ],
        },
      ],
    };
  }

  it("an image with no caption → one image attachment, contentText null (blank bubble, not lost)", () => {
    const [result] = whatsappAdapter.parseInboundEvent(
      entryWith({ type: "image", image: { id: "media-123", mime_type: "image/jpeg", sha256: "abc" } })
    );
    expect(result.attachments).toEqual([
      { type: "image", providerMediaId: "media-123", mimeType: "image/jpeg", filename: null },
    ]);
    expect(result.contentText).toBeNull();
  });

  it("an image WITH a caption → caption becomes contentText, not a blank bubble", () => {
    const [result] = whatsappAdapter.parseInboundEvent(
      entryWith({
        type: "image",
        image: { id: "media-456", mime_type: "image/jpeg", sha256: "abc", caption: "my passport" },
      })
    );
    expect(result.contentText).toBe("my passport");
    expect(result.attachments[0]).toMatchObject({ type: "image", providerMediaId: "media-456" });
  });

  it("a document carries filename AND caption", () => {
    const [result] = whatsappAdapter.parseInboundEvent(
      entryWith({
        type: "document",
        document: { id: "media-789", mime_type: "application/pdf", filename: "transcript.pdf", caption: "transcript" },
      })
    );
    expect(result.attachments).toEqual([
      { type: "document", providerMediaId: "media-789", mimeType: "application/pdf", filename: "transcript.pdf" },
    ]);
    expect(result.contentText).toBe("transcript");
  });

  it("audio/video/sticker all map through the same shape", () => {
    for (const type of ["audio", "video", "sticker"] as const) {
      const [result] = whatsappAdapter.parseInboundEvent(
        entryWith({ type, [type]: { id: `media-${type}`, mime_type: `${type}/x` } })
      );
      expect(result.attachments).toEqual([
        { type, providerMediaId: `media-${type}`, mimeType: `${type}/x`, filename: null },
      ]);
    }
  });

  it("a plain text message still has zero attachments (no regression)", () => {
    const [result] = whatsappAdapter.parseInboundEvent(entryWith({ type: "text", text: { body: "hello" } }));
    expect(result.attachments).toEqual([]);
    expect(result.contentText).toBe("hello");
  });
});

describe("EDGEX-275 — senders without a phone number (Meta's business-scoped user IDs)", () => {
  const BSUID = "US.13491208655302741918";

  beforeEach(() => {
    process.env.INBOX_WHATSAPP_ENABLED = "true";
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    delete process.env.INBOX_WHATSAPP_ENABLED;
  });

  const payload = (contact: Record<string, unknown>, sender: Record<string, unknown>) => ({
    entry: [{ changes: [{ value: {
      metadata: { phone_number_id: "763071190215976" },
      contacts: [contact],
      messages: [{ id: "wamid.1", timestamp: "1750000000", type: "text", text: { body: "hi test" }, ...sender }],
    } }] }],
  });
  const parse = (contact: Record<string, unknown>, sender: Record<string, unknown>) =>
    whatsappAdapter.parseInboundEvent(payload(contact, sender))[0];

  it("EDGEX-276: the BSUID rides along whether or not the phone is present", () => {
    expect(parse({ wa_id: "9779818000000", user_id: BSUID }, { from: "9779818000000", from_user_id: BSUID }).contactBsuid).toBe(BSUID);
    expect(parse({ user_id: BSUID }, { from_user_id: BSUID }).contactBsuid).toBe(BSUID);
    expect(parse({ wa_id: "9779818000000" }, { from: "9779818000000" }).contactBsuid).toBeNull();
  });

  it("old shape (from + wa_id) is unchanged", () => {
    const m = parse({ wa_id: "9779818000000", profile: { name: "Ram" } }, { from: "9779818000000" });
    expect(m).toMatchObject({ externalContactId: "9779818000000", contactPhone: "+9779818000000", contactDisplayName: "Ram" });
  });

  it("new shape with the phone still shared: the phone stays the sender id", () => {
    const m = parse({ wa_id: "9779818000000", user_id: BSUID }, { from: "9779818000000", from_user_id: BSUID });
    expect(m).toMatchObject({ externalContactId: "9779818000000", contactPhone: "+9779818000000" });
  });

  it("no `from` but contacts[].wa_id: uses wa_id", () => {
    const m = parse({ wa_id: "9779818000000", user_id: BSUID }, { from_user_id: BSUID });
    expect(m).toMatchObject({ externalContactId: "9779818000000", contactPhone: "+9779818000000" });
  });

  it("no phone at all: the BSUID is the sender id, phone is null, the contact's name still pairs", () => {
    const m = parse({ user_id: BSUID, profile: { name: "Ram" } }, { from_user_id: BSUID });
    expect(m).toMatchObject({ externalContactId: BSUID, contactPhone: null, contactDisplayName: "Ram", contentText: "hi test" });
  });

  it("nothing usable: no crash, empty id, and one warning with key names only", async () => {
    const { logger } = await import("@/lib/logger");
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined as never);
    const m = parse({ profile: { name: "Secret Name" } }, {});
    expect(m).toMatchObject({ externalContactId: "", contactPhone: null });
    expect(warn).toHaveBeenCalledTimes(1);
    const logged = warn.mock.calls[0][0] as unknown as { messageKeys: string[]; contactKeys: string[] };
    expect(logged.messageKeys).toContain("text");
    expect(logged.contactKeys).toEqual(["profile"]);
    expect(JSON.stringify(warn.mock.calls[0])).not.toMatch(/Secret Name|hi test/);
  });

  const template = { name: "intake", languageCode: "en" };
  const media = { type: "image" as const, providerMediaId: "media-1" };
  for (const [kind, content] of [["text", { text: "hello" }], ["template", { text: "x", template }], ["media", { text: "", media }]] as const) {
    it(`${kind} reply: a BSUID goes in "recipient", a phone in "to"`, async () => {
      for (const [id, field, other] of [[BSUID, "recipient", "to"], ["9779818000000", "to", "recipient"]] as const) {
        const fetchMock = mockFetchOnce({ messages: [{ id: "wamid.out" }] });
        await whatsappAdapter.sendMessage(CHANNEL, { ...CONVERSATION, external_contact_id: id }, content);
        const body = JSON.parse((fetchMock.mock.calls[0] as [string, RequestInit])[1].body as string);
        expect(body[field]).toBe(id);
        expect(body).not.toHaveProperty(other);
      }
    });
  }
});

describe("whatsappAdapter.parseInboundEvent — button and list replies (EDGEX-274)", () => {
  beforeEach(() => {
    process.env.INBOX_WHATSAPP_ENABLED = "true";
  });
  afterEach(() => {
    delete process.env.INBOX_WHATSAPP_ENABLED;
  });
  const parse = (message: Record<string, unknown>) =>
    whatsappAdapter.parseInboundEvent({
      entry: [{ changes: [{ value: { metadata: { phone_number_id: "pn" }, messages: [{ id: "wamid.1", from: "977980", timestamp: "1765879200", ...message }] } }] }],
    })[0];

  it("a tapped button: the title is the text, the value is kept", () => {
    expect(parse({ type: "interactive", interactive: { type: "button_reply", button_reply: { id: "fees_au", title: "Fees" } } })).toMatchObject({
      contentText: "Fees", interactiveReply: { kind: "button", id: "fees_au", title: "Fees" },
    });
  });
  it("a list choice: title, value and description", () => {
    expect(parse({ type: "interactive", interactive: { type: "list_reply", list_reply: { id: "au", title: "Australia", description: "Feb, Jul" } } })).toMatchObject({
      contentText: "Australia", interactiveReply: { kind: "list", id: "au", title: "Australia", description: "Feb, Jul" },
    });
  });
  it("a template's quick-reply button: payload and text", () => {
    expect(parse({ type: "button", button: { payload: "STOP", text: "Stop promotions" } })).toMatchObject({
      contentText: "Stop promotions", interactiveReply: { kind: "button", id: "STOP", title: "Stop promotions" },
    });
  });
  it("a choice without a title still isn't blank", () => {
    expect(parse({ type: "interactive", interactive: { type: "button_reply", button_reply: { id: "yes" } } }).contentText).toBe("yes");
  });
  it.each([
    ["Location", { type: "location", location: { latitude: 27.7, longitude: 85.3 } }],
    ["Contact card", { type: "contacts", contacts: [{ name: { formatted_name: "Ram" } }] }],
    ["Message type not supported", { type: "unsupported" }],
    ["Message type not supported", { type: "order", order: {} }],
  ])("nothing to read: labelled '%s' and marked as unreadable", (label, message) => {
    expect(parse(message)).toMatchObject({ contentText: label, interactiveReply: { kind: "unreadable", id: null, title: null } });
  });
  it("the word Location, typed, is just text; a photo with no caption and a reaction get no label", () => {
    expect(parse({ type: "text", text: { body: "Location" } })).not.toHaveProperty("interactiveReply");
    expect(parse({ type: "image", image: { id: "1" } })).not.toHaveProperty("interactiveReply");
    expect(parse({ type: "image", image: { id: "1" } }).contentText).toBeNull();
    expect(parse({ type: "reaction", reaction: { emoji: "x" } })).not.toHaveProperty("interactiveReply");
  });
  it("a normal text message is unchanged, and an unknown type doesn't crash", () => {
    expect(parse({ type: "text", text: { body: "hi" } })).not.toHaveProperty("interactiveReply");
    expect(parse({ type: "reaction", reaction: { emoji: "x" } }).contentText).toBeNull();
  });
});

describe("whatsappAdapter — a call to Meta has a time limit (EDGEX-274)", () => {
  it("every send carries an abort signal", async () => {
    process.env.INBOX_WHATSAPP_ENABLED = "true";
    const fetchMock = mockFetchOnce({ messages: [{ id: "w" }] });
    await whatsappAdapter.sendMessage(CHANNEL, CONVERSATION, { text: "hi" });
    expect((fetchMock.mock.calls[0][1] as RequestInit).signal).toBeInstanceOf(AbortSignal);
    vi.unstubAllGlobals();
    delete process.env.INBOX_WHATSAPP_ENABLED;
  });
});
