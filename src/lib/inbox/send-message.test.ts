import { describe, it, expect, vi, beforeEach } from "vitest";

// Focused on the session-window guard's new "a template clears the guard"
// behavior — the rest of sendMessage's pipeline (row insert, token decrypt,
// provider dispatch) is pre-existing and unchanged by this branch.

const getAdapterMock = vi.fn();
const decryptTokenMock = vi.fn((t: string) => t);

vi.mock("./adapters", () => ({ getAdapter: getAdapterMock }));
vi.mock("./crypto", () => ({ decryptToken: decryptTokenMock }));

function fakeSupabase(opts: { lastInboundTs: string | null; conversationOverrides?: Record<string, unknown> }) {
  const messageUpdates: Record<string, unknown>[] = [];
  const conversationUpdates: Record<string, unknown>[] = [];

  return {
    db: {
      from(table: string) {
        if (table === "conversations") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  single: () =>
                    Promise.resolve({
                      data: {
                        id: "conv-1",
                        tenant_id: "tenant-1",
                        channel_id: "channel-1",
                        provider: "whatsapp",
                        external_contact_id: "9779818000000",
                        contact_phone: "+9779818000000",
                        contact_display_name: "Test Contact",
                        lead_id: null,
                        ai_autonomy: "off",
                        ...opts.conversationOverrides,
                      },
                      error: null,
                    }),
                }),
              }),
            }),
            update: (patch: Record<string, unknown>) => {
              conversationUpdates.push(patch);
              return { eq: () => ({ eq: () => Promise.resolve({ data: null, error: null }) }) };
            },
          };
        }
        if (table === "inbox_channels") {
          return {
            select: () => ({
              eq: () => ({
                single: () =>
                  Promise.resolve({
                    data: {
                      id: "channel-1",
                      tenant_id: "tenant-1",
                      provider: "whatsapp",
                      external_account_id: "1143343632197234",
                      display_name: "Test WA",
                      status: "connected",
                      access_token: "encrypted-token",
                      webhook_verify_token_hash: null,
                      meta: {},
                    },
                    error: null,
                  }),
              }),
            }),
          };
        }
        if (table === "inbox_opt_outs") {
          // nobody typed STOP (EDGEX-274); the STOP cases are in send-message.opt-out.test.ts
          return { select: () => ({ eq: () => ({ eq: () => ({ in: () => Promise.resolve({ data: [], error: null }) }) }) }) };
        }
        if (table === "messages") {
          return {
            select: () => ({
              eq: () => ({
                eq: () => ({
                  eq: () => ({
                    order: () => ({
                      limit: () => ({
                        maybeSingle: () =>
                          Promise.resolve({
                            data: opts.lastInboundTs ? { provider_timestamp: opts.lastInboundTs, created_at: opts.lastInboundTs } : null,
                            error: null,
                          }),
                      }),
                    }),
                  }),
                }),
              }),
            }),
            insert: () => ({
              select: () => ({ single: () => Promise.resolve({ data: { id: "msg-1" }, error: null }) }),
            }),
            update: (patch: Record<string, unknown>) => {
              messageUpdates.push(patch);
              return { eq: () => ({ eq: () => Promise.resolve({ data: null, error: null }) }) };
            },
          };
        }
        throw new Error(`unexpected table: ${table}`);
      },
    },
    messageUpdates,
    conversationUpdates,
  };
}

const WHATSAPP_CAPABILITIES = {
  sessionWindowHours: 24,
  requiresTemplateOutsideWindow: true,
  supportsTemplates: true,
  supportsHandover: false,
  supportsTypingIndicator: true,
};

describe("sendMessage — session-window guard", () => {
  beforeEach(() => {
    getAdapterMock.mockReset();
    decryptTokenMock.mockClear();
  });

  it("fails with OUTSIDE_SESSION_WINDOW when outside the window and no template is supplied (existing behavior, unchanged)", async () => {
    const adapterSendMock = vi.fn();
    getAdapterMock.mockReturnValue({ capabilities: WHATSAPP_CAPABILITIES, sendMessage: adapterSendMock });
    const fake = fakeSupabase({ lastInboundTs: new Date(Date.now() - 48 * 3600 * 1000).toISOString() });
    vi.resetModules();
    vi.doMock("@/lib/supabase/server", () => ({ createServiceClient: () => Promise.resolve(fake.db) }));
    vi.doMock("./adapters", () => ({ getAdapter: getAdapterMock }));
    vi.doMock("./crypto", () => ({ decryptToken: decryptTokenMock }));
    const { sendMessage } = await import("./send-message");

    const result = await sendMessage({
      tenantId: "tenant-1",
      conversationId: "conv-1",
      content: "hey following up",
      author: { type: "human_agent", userId: "user-1" },
    });

    expect(result.status).toBe("failed");
    expect(result.error).toMatch(/OUTSIDE_SESSION_WINDOW/);
    expect(adapterSendMock).not.toHaveBeenCalled();
  });

  it("proceeds to send when outside the window BUT a template is supplied — the real fix", async () => {
    const adapterSendMock = vi.fn().mockResolvedValue({ providerMessageId: "wamid.tpl1", sentAt: new Date().toISOString() });
    getAdapterMock.mockReturnValue({ capabilities: WHATSAPP_CAPABILITIES, sendMessage: adapterSendMock });
    const fake = fakeSupabase({ lastInboundTs: new Date(Date.now() - 48 * 3600 * 1000).toISOString() });
    vi.resetModules();
    vi.doMock("@/lib/supabase/server", () => ({ createServiceClient: () => Promise.resolve(fake.db) }));
    vi.doMock("./adapters", () => ({ getAdapter: getAdapterMock }));
    vi.doMock("./crypto", () => ({ decryptToken: decryptTokenMock }));
    const { sendMessage } = await import("./send-message");

    const result = await sendMessage({
      tenantId: "tenant-1",
      conversationId: "conv-1",
      content: "Hi Anita, your application is ready to review.",
      author: { type: "human_agent", userId: "user-1" },
      template: { name: "application_ready_v1", languageCode: "en_US" },
    });

    expect(result.status).toBe("sent");
    expect(result.providerMessageId).toBe("wamid.tpl1");
    expect(adapterSendMock).toHaveBeenCalledTimes(1);
    const [, , content] = adapterSendMock.mock.calls[0];
    expect(content.template).toEqual({ name: "application_ready_v1", languageCode: "en_US" });
  });

  it("proceeds normally when inside the window and no template is supplied (existing free-text path, unaffected)", async () => {
    const adapterSendMock = vi.fn().mockResolvedValue({ providerMessageId: "wamid.text1", sentAt: new Date().toISOString() });
    getAdapterMock.mockReturnValue({ capabilities: WHATSAPP_CAPABILITIES, sendMessage: adapterSendMock });
    const fake = fakeSupabase({ lastInboundTs: new Date().toISOString() });
    vi.resetModules();
    vi.doMock("@/lib/supabase/server", () => ({ createServiceClient: () => Promise.resolve(fake.db) }));
    vi.doMock("./adapters", () => ({ getAdapter: getAdapterMock }));
    vi.doMock("./crypto", () => ({ decryptToken: decryptTokenMock }));
    const { sendMessage } = await import("./send-message");

    const result = await sendMessage({
      tenantId: "tenant-1",
      conversationId: "conv-1",
      content: "Sure, see you then!",
      author: { type: "human_agent", userId: "user-1" },
    });

    expect(result.status).toBe("sent");
    expect(adapterSendMock).toHaveBeenCalledTimes(1);
    const [, , content] = adapterSendMock.mock.calls[0];
    expect(content.template).toBeUndefined();
  });
});

// D4 (docs/WHATSAPP-GOLIVE-SONNET-BRIEF.md / docs/INBOX-ATTACHMENTS-BRIEF.md): outbound
// is the mirror of inbound — upload bytes to the provider FIRST (it hands back a media
// id only after it has the bytes), THEN send a message referencing that id, THEN store
// our own copy so the thread renders consistently and survives the provider's retention.
describe("sendMessage — outbound attachments (D4)", () => {
  const putBytesMock = vi.fn();
  vi.doMock("@/lib/storage/provider", () => ({ getStorageProvider: () => ({ putBytes: putBytesMock }) }));

  beforeEach(() => {
    getAdapterMock.mockReset();
    decryptTokenMock.mockClear();
    putBytesMock.mockReset();
    putBytesMock.mockResolvedValue(undefined);
  });

  const ATTACHMENT = {
    bytes: new Uint8Array([1, 2, 3, 4]),
    filename: "passport.jpg",
    mimeType: "image/jpeg",
    type: "image" as const,
  };

  it("uploads to the provider first, sends referencing the returned media id, then stores our own copy", async () => {
    const uploadMediaMock = vi.fn().mockResolvedValue({ providerMediaId: "media-xyz" });
    const adapterSendMock = vi.fn().mockResolvedValue({ providerMessageId: "wamid.img1", sentAt: new Date().toISOString() });
    getAdapterMock.mockReturnValue({ capabilities: WHATSAPP_CAPABILITIES, sendMessage: adapterSendMock, uploadMedia: uploadMediaMock });
    const fake = fakeSupabase({ lastInboundTs: new Date().toISOString() });
    vi.resetModules();
    vi.doMock("@/lib/supabase/server", () => ({ createServiceClient: () => Promise.resolve(fake.db) }));
    vi.doMock("@/lib/storage/provider", () => ({ getStorageProvider: () => ({ putBytes: putBytesMock }) }));
    vi.doMock("./adapters", () => ({ getAdapter: getAdapterMock }));
    vi.doMock("./crypto", () => ({ decryptToken: decryptTokenMock }));
    const { sendMessage } = await import("./send-message");

    const result = await sendMessage({
      tenantId: "tenant-1",
      conversationId: "conv-1",
      content: "my passport",
      author: { type: "human_agent", userId: "user-1" },
      attachment: ATTACHMENT,
    });

    expect(uploadMediaMock).toHaveBeenCalledWith(expect.anything(), ATTACHMENT.bytes, "image/jpeg", "passport.jpg");
    // Upload happens BEFORE sendMessage — the media id it returns must already be on
    // the content sendMessage is called with.
    expect(adapterSendMock).toHaveBeenCalledTimes(1);
    const [, , content] = adapterSendMock.mock.calls[0];
    expect(content.media).toEqual({ type: "image", providerMediaId: "media-xyz", filename: "passport.jpg" });

    expect(putBytesMock).toHaveBeenCalledWith("inbox-media", expect.stringContaining("tenant-1/inbox/conv-1/msg-1-0"), ATTACHMENT.bytes, "image/jpeg");
    expect(result.status).toBe("sent");
    // EDGEX-278: the caption is the preview; a photo with no caption reads "Photo"
    expect(fake.conversationUpdates.some((u) => u.last_message_preview === "my passport")).toBe(true);

    const finalUpdate = fake.messageUpdates[fake.messageUpdates.length - 1];
    expect(finalUpdate.attachments).toEqual([
      expect.objectContaining({ type: "image", provider_media_id: "media-xyz", bucket: "inbox-media", filename: "passport.jpg" }),
    ]);
  });

  it("fails cleanly (never calls sendMessage) when the provider upload itself fails", async () => {
    const uploadMediaMock = vi.fn().mockRejectedValue(new Error("Meta rejected the upload"));
    const adapterSendMock = vi.fn();
    getAdapterMock.mockReturnValue({ capabilities: WHATSAPP_CAPABILITIES, sendMessage: adapterSendMock, uploadMedia: uploadMediaMock });
    const fake = fakeSupabase({ lastInboundTs: new Date().toISOString() });
    vi.resetModules();
    vi.doMock("@/lib/supabase/server", () => ({ createServiceClient: () => Promise.resolve(fake.db) }));
    vi.doMock("@/lib/storage/provider", () => ({ getStorageProvider: () => ({ putBytes: putBytesMock }) }));
    vi.doMock("./adapters", () => ({ getAdapter: getAdapterMock }));
    vi.doMock("./crypto", () => ({ decryptToken: decryptTokenMock }));
    const { sendMessage } = await import("./send-message");

    const result = await sendMessage({
      tenantId: "tenant-1",
      conversationId: "conv-1",
      content: "",
      author: { type: "human_agent", userId: "user-1" },
      attachment: ATTACHMENT,
    });

    expect(result.status).toBe("failed");
    expect(result.error).toMatch(/Meta rejected the upload/);
    expect(adapterSendMock).not.toHaveBeenCalled();
    expect(putBytesMock).not.toHaveBeenCalled();
  });

  it("fails cleanly when the provider doesn't support attachments at all", async () => {
    const adapterSendMock = vi.fn();
    getAdapterMock.mockReturnValue({ capabilities: WHATSAPP_CAPABILITIES, sendMessage: adapterSendMock }); // no uploadMedia
    const fake = fakeSupabase({ lastInboundTs: new Date().toISOString() });
    vi.resetModules();
    vi.doMock("@/lib/supabase/server", () => ({ createServiceClient: () => Promise.resolve(fake.db) }));
    vi.doMock("@/lib/storage/provider", () => ({ getStorageProvider: () => ({ putBytes: putBytesMock }) }));
    vi.doMock("./adapters", () => ({ getAdapter: getAdapterMock }));
    vi.doMock("./crypto", () => ({ decryptToken: decryptTokenMock }));
    const { sendMessage } = await import("./send-message");

    const result = await sendMessage({
      tenantId: "tenant-1",
      conversationId: "conv-1",
      content: "",
      author: { type: "human_agent", userId: "user-1" },
      attachment: ATTACHMENT,
    });

    expect(result.status).toBe("failed");
    expect(result.error).toMatch(/does not support attachments/);
    expect(adapterSendMock).not.toHaveBeenCalled();
  });

  it("an attachment outside the session window still requires a template — media alone does not clear the guard", async () => {
    const uploadMediaMock = vi.fn();
    const adapterSendMock = vi.fn();
    getAdapterMock.mockReturnValue({ capabilities: WHATSAPP_CAPABILITIES, sendMessage: adapterSendMock, uploadMedia: uploadMediaMock });
    const fake = fakeSupabase({ lastInboundTs: new Date(Date.now() - 48 * 3600 * 1000).toISOString() });
    vi.resetModules();
    vi.doMock("@/lib/supabase/server", () => ({ createServiceClient: () => Promise.resolve(fake.db) }));
    vi.doMock("@/lib/storage/provider", () => ({ getStorageProvider: () => ({ putBytes: putBytesMock }) }));
    vi.doMock("./adapters", () => ({ getAdapter: getAdapterMock }));
    vi.doMock("./crypto", () => ({ decryptToken: decryptTokenMock }));
    const { sendMessage } = await import("./send-message");

    const result = await sendMessage({
      tenantId: "tenant-1",
      conversationId: "conv-1",
      content: "",
      author: { type: "human_agent", userId: "user-1" },
      attachment: ATTACHMENT,
    });

    expect(result.status).toBe("failed");
    expect(result.error).toMatch(/OUTSIDE_SESSION_WINDOW/);
    expect(uploadMediaMock).not.toHaveBeenCalled();
    expect(adapterSendMock).not.toHaveBeenCalled();
  });
});

// Website chat shows the replying counselor's name: sendMessage asks the adapter (when it offers
// resolveSenderToken) for that person's own credential, only for human replies, and never lets a
// problem there block the reply — it falls back to the channel's own credential.
describe("sendMessage — replying as the counselor (adapter.resolveSenderToken)", () => {
  const NO_WINDOW = { sessionWindowHours: null, requiresTemplateOutsideWindow: false, supportsTemplates: false, supportsHandover: false, supportsTypingIndicator: false };

  async function run(adapter: Record<string, unknown>, author: { type: "human_agent"; userId: string } | { type: "ai_agent"; aiMetadata: Record<string, unknown> }) {
    getAdapterMock.mockReset();
    getAdapterMock.mockReturnValue({ capabilities: NO_WINDOW, ...adapter });
    const fake = fakeSupabase({ lastInboundTs: new Date().toISOString() });
    vi.resetModules();
    vi.doMock("@/lib/supabase/server", () => ({ createServiceClient: () => Promise.resolve(fake.db) }));
    vi.doMock("./adapters", () => ({ getAdapter: getAdapterMock }));
    vi.doMock("./crypto", () => ({ decryptToken: decryptTokenMock }));
    const { sendMessage } = await import("./send-message");
    return sendMessage({ tenantId: "tenant-1", conversationId: "conv-1", content: "Hello", author });
  }

  it("sends with the counselor's own credential when the adapter provides one", async () => {
    const resolve = vi.fn().mockResolvedValue("anil-token");
    const send = vi.fn().mockResolvedValue({ providerMessageId: "cw-1", sentAt: new Date().toISOString() });

    const result = await run({ resolveSenderToken: resolve, sendMessage: send }, { type: "human_agent", userId: "user-1" });

    expect(result.status).toBe("sent");
    expect(resolve).toHaveBeenCalledWith(expect.objectContaining({ userId: "user-1", channel: expect.objectContaining({ access_token: "encrypted-token" }) }));
    expect(send.mock.calls[0][0].access_token).toBe("anil-token");
  });

  it("keeps the channel's own credential when the adapter returns null", async () => {
    const send = vi.fn().mockResolvedValue({ providerMessageId: "cw-2", sentAt: new Date().toISOString() });
    await run({ resolveSenderToken: vi.fn().mockResolvedValue(null), sendMessage: send }, { type: "human_agent", userId: "user-1" });
    expect(send.mock.calls[0][0].access_token).toBe("encrypted-token");
  });

  it("still sends, with the channel's credential, when resolving the person's identity throws", async () => {
    const send = vi.fn().mockResolvedValue({ providerMessageId: "cw-3", sentAt: new Date().toISOString() });
    const result = await run(
      { resolveSenderToken: vi.fn().mockRejectedValue(new Error("Chatwoot returned HTTP 401")), sendMessage: send },
      { type: "human_agent", userId: "user-1" }
    );
    expect(result.status).toBe("sent");
    expect(send.mock.calls[0][0].access_token).toBe("encrypted-token");
  });

  it("does not ask for a person's identity on AI replies", async () => {
    const resolve = vi.fn();
    const send = vi.fn().mockResolvedValue({ providerMessageId: "cw-4", sentAt: new Date().toISOString() });
    await run({ resolveSenderToken: resolve, sendMessage: send }, { type: "ai_agent", aiMetadata: {} });
    expect(resolve).not.toHaveBeenCalled();
  });
});

describe("sendMessage — rich blocks", () => {
  it("passes richBlocks to the adapter only; the stored row is plain text and never holds them", async () => {
    const adapterSendMock = vi.fn().mockResolvedValue({ providerMessageId: "cw-9", sentAt: new Date().toISOString() });
    getAdapterMock.mockReset();
    getAdapterMock.mockReturnValue({ capabilities: WHATSAPP_CAPABILITIES, sendMessage: adapterSendMock });
    const fake = fakeSupabase({ lastInboundTs: new Date().toISOString() });
    const inserts: Record<string, unknown>[] = [];
    const realFrom = fake.db.from.bind(fake.db);
    fake.db.from = (table: string) => {
      const t = realFrom(table) as Record<string, unknown>;
      if (table !== "messages") return t as never;
      const realInsert = t.insert as (row: Record<string, unknown>) => unknown;
      return { ...t, insert: (row: Record<string, unknown>) => { inserts.push(row); return realInsert(row); } } as never;
    };
    vi.resetModules();
    vi.doMock("@/lib/supabase/server", () => ({ createServiceClient: () => Promise.resolve(fake.db) }));
    vi.doMock("./adapters", () => ({ getAdapter: getAdapterMock }));
    vi.doMock("./crypto", () => ({ decryptToken: decryptTokenMock }));
    const { sendMessage } = await import("./send-message");

    const blocks = [{ type: "quick_chips", chips: [{ label: "Talk to a counselor" }] }];
    const result = await sendMessage({ tenantId: "tenant-1", conversationId: "conv-1", content: "Plain text version", richBlocks: blocks, richText: "Lead-in", author: { type: "ai_agent", aiMetadata: {} } });

    expect(result.status).toBe("sent");
    expect(adapterSendMock.mock.calls[0][2].richBlocks).toEqual(blocks);
    expect(adapterSendMock.mock.calls[0][2].richText).toBe("Lead-in");
    expect(adapterSendMock.mock.calls[0][2].text).toBe("Plain text version");
    expect(inserts).toHaveLength(1);
    expect(inserts[0].content_text).toBe("Plain text version");
    expect(JSON.stringify(inserts[0])).not.toContain("Talk to a counselor");
  });

  it("a counselor's reply on a website chat carries their profile first name (senderName); the AI's and other providers' do not", async () => {
    for (const [provider, author, expected] of [
      ["chatwoot", { type: "human_agent", userId: "user-1" }, "Sneha"],
      ["chatwoot", { type: "ai_agent", aiMetadata: {} }, undefined],
      ["whatsapp", { type: "human_agent", userId: "user-1" }, undefined],
    ] as const) {
      const adapterSendMock = vi.fn().mockResolvedValue({ providerMessageId: "cw-1", sentAt: new Date().toISOString() });
      getAdapterMock.mockReset();
      getAdapterMock.mockReturnValue({ capabilities: WHATSAPP_CAPABILITIES, sendMessage: adapterSendMock });
      const fake = fakeSupabase({ lastInboundTs: new Date().toISOString(), conversationOverrides: { provider } });
      (fake.db as unknown as Record<string, unknown>).auth = { admin: { getUserById: async () => ({ data: { user: { user_metadata: { name: "Sneha Rai" } } } }) } };
      vi.resetModules();
      vi.doMock("@/lib/supabase/server", () => ({ createServiceClient: () => Promise.resolve(fake.db) }));
      vi.doMock("./adapters", () => ({ getAdapter: getAdapterMock }));
      vi.doMock("./crypto", () => ({ decryptToken: decryptTokenMock }));
      const { sendMessage } = await import("./send-message");
      await sendMessage({ tenantId: "tenant-1", conversationId: "conv-1", content: "Hi", author: author as never });
      expect(adapterSendMock.mock.calls[0][2].senderName).toBe(expected);
    }
  });

  it("tells the adapter a message is the AI's (aiAuthored) and passes the ask; a person's message is not", async () => {
    for (const [author, expectAi] of [[{ type: "ai_agent", aiMetadata: {} }, true], [{ type: "human_agent", userId: "u1" }, false]] as const) {
      const adapterSendMock = vi.fn().mockResolvedValue({ providerMessageId: "cw-1", sentAt: new Date().toISOString() });
      getAdapterMock.mockReset();
      getAdapterMock.mockReturnValue({ capabilities: WHATSAPP_CAPABILITIES, sendMessage: adapterSendMock });
      const fake = fakeSupabase({ lastInboundTs: new Date().toISOString() });
      vi.resetModules();
      vi.doMock("@/lib/supabase/server", () => ({ createServiceClient: () => Promise.resolve(fake.db) }));
      vi.doMock("./adapters", () => ({ getAdapter: getAdapterMock }));
      vi.doMock("./crypto", () => ({ decryptToken: decryptTokenMock }));
      const { sendMessage } = await import("./send-message");
      await sendMessage({ tenantId: "tenant-1", conversationId: "conv-1", content: "Hi", ask: "whatsapp", author: author as never });
      expect(adapterSendMock.mock.calls[0][2].aiAuthored).toBe(expectAi);
      expect(adapterSendMock.mock.calls[0][2].ask).toBe("whatsapp");
    }
  });
});

// EDGEX-264: plain-English failures, the reply-window answer, and an atomic text-only Retry.
describe("sendMessage — EDGEX-264 reliability", () => {
  const HOUR = 3600 * 1000;
  const CONV = { id: "conv-1", tenant_id: "tenant-1", channel_id: "channel-1", provider: "whatsapp", external_contact_id: "977", contact_phone: null, contact_display_name: null, lead_id: null, ai_autonomy: "off" };
  const CHANNEL = { id: "channel-1", tenant_id: "tenant-1", provider: "whatsapp", external_account_id: "pn", display_name: "WA", status: "active", access_token: "enc", webhook_verify_token_hash: null, meta: {} };
  const inbound = (msAgo: number) => ({ id: "in-1", tenant_id: "tenant-1", conversation_id: "conv-1", direction: "inbound", provider_timestamp: new Date(Date.now() - msAgo).toISOString(), created_at: new Date(Date.now() - msAgo).toISOString() });

  async function load(messages: Record<string, unknown>[], adapter: Record<string, unknown>) {
    const { fakeSupabase: makeFake } = await import("@/test/fake-supabase");
    const fake = makeFake({ conversations: [CONV, { ...CONV, id: "conv-2" }], inbox_channels: [CHANNEL], messages });
    getAdapterMock.mockReset();
    getAdapterMock.mockReturnValue({ capabilities: WHATSAPP_CAPABILITIES, ...adapter });
    vi.resetModules();
    vi.doMock("@/lib/supabase/server", () => ({ createServiceClient: () => Promise.resolve(fake.db) }));
    vi.doMock("./adapters", () => ({ getAdapter: getAdapterMock }));
    vi.doMock("./crypto", () => ({ decryptToken: decryptTokenMock }));
    const mod = await import("./send-message");
    const errors = await import("./meta-errors");
    return { fake, ...mod, ...errors };
  }

  const human = { type: "human_agent" as const, userId: "user-1" };

  it("outside the window: no insert, no adapter call, error OUTSIDE_SESSION_WINDOW and windowClosedAt = last inbound + 24h", async () => {
    const send = vi.fn();
    const { fake, sendMessage } = await load([inbound(30 * HOUR)], { sendMessage: send });
    const r = await sendMessage({ tenantId: "tenant-1", conversationId: "conv-1", content: "late", author: human });
    expect(r).toMatchObject({ status: "failed", error: "OUTSIDE_SESSION_WINDOW", messageId: "", retryable: false });
    const expected = new Date(new Date(fake.tables.messages[0].provider_timestamp as string).getTime() + 24 * HOUR).toISOString();
    expect(r.windowClosedAt).toBe(expected);
    expect(send).not.toHaveBeenCalled();
    expect(fake.calls.some((c) => c.op === "insert")).toBe(false);
  });

  it("outside the window with no inbound ever: windowClosedAt is null", async () => {
    const { sendMessage } = await load([], { sendMessage: vi.fn() });
    const r = await sendMessage({ tenantId: "tenant-1", conversationId: "conv-1", content: "hi", author: human });
    expect(r.error).toBe("OUTSIDE_SESSION_WINDOW");
    expect(r.windowClosedAt).toBeNull();
  });

  it("provider failure: returns the plain message + retryable, stores [code] on the row", async () => {
    const send = vi.fn();
    const { fake, sendMessage, MetaSendError } = await load([inbound(HOUR)], { sendMessage: send });
    send.mockRejectedValue(new MetaSendError({ code: 131000, message: "WhatsApp had a temporary problem. Retry in a moment.", retryable: true }));
    const r = await sendMessage({ tenantId: "tenant-1", conversationId: "conv-1", content: "hello", author: human });
    expect(r).toMatchObject({ status: "failed", error: "WhatsApp had a temporary problem. Retry in a moment.", retryable: true, providerMessageId: null });
    const row = fake.tables.messages.find((m) => m.id === r.messageId)!;
    expect(row).toMatchObject({ status: "failed", error: "[131000] WhatsApp had a temporary problem. Retry in a moment." });
  });

  it("a non-Meta error is stored as-is and never retryable", async () => {
    const { sendMessage } = await load([inbound(HOUR)], { sendMessage: vi.fn().mockRejectedValue(new Error("boom")) });
    const r = await sendMessage({ tenantId: "tenant-1", conversationId: "conv-1", content: "x", author: human });
    expect(r).toMatchObject({ status: "failed", error: "boom", retryable: false });
  });

  it("a failed file send notes the file (no bytes) and is never retryable", async () => {
    const upload = vi.fn();
    const { fake, sendMessage, MetaSendError } = await load([inbound(HOUR)], { sendMessage: vi.fn(), uploadMedia: upload });
    upload.mockRejectedValue(new MetaSendError({ code: 131000, message: "temp", retryable: true }));
    const r = await sendMessage({
      tenantId: "tenant-1", conversationId: "conv-1", content: "", author: human,
      attachment: { bytes: new Uint8Array([1]), filename: "a.pdf", mimeType: "application/pdf", type: "document" },
    });
    expect(r.retryable).toBe(false);
    const row = fake.tables.messages.find((m) => m.id === r.messageId)!;
    expect(row.attachments).toEqual([{ type: "document", filename: "a.pdf", mime_type: "application/pdf", error: "not sent" }]);
  });

  const failedRow = (over: Record<string, unknown> = {}) => ({
    id: "failed-1", tenant_id: "tenant-1", conversation_id: "conv-1", direction: "outbound", status: "failed",
    content_text: "the original text", attachments: null, error: "[131000] temp", ...over,
  });

  it("retry flips only that failed row, sends its own content_text, and a second retry is refused", async () => {
    const send = vi.fn().mockResolvedValue({ providerMessageId: "wamid.retry", sentAt: new Date().toISOString() });
    const { fake, sendMessage, RetryNotAllowedError } = await load([inbound(HOUR), failedRow()], { sendMessage: send });
    const r = await sendMessage({ tenantId: "tenant-1", conversationId: "conv-1", content: "", author: human, retryMessageId: "failed-1" });
    expect(r).toMatchObject({ messageId: "failed-1", status: "sent", providerMessageId: "wamid.retry" });
    expect(send.mock.calls[0][2].text).toBe("the original text");
    expect(fake.calls.some((c) => c.op === "insert")).toBe(false);
    const row = fake.tables.messages.find((m) => m.id === "failed-1")!;
    expect(row).toMatchObject({ status: "sent", error: null });

    await expect(sendMessage({ tenantId: "tenant-1", conversationId: "conv-1", content: "", author: human, retryMessageId: "failed-1" })).rejects.toBeInstanceOf(RetryNotAllowedError);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("retry is refused for another tenant's or another conversation's row", async () => {
    const send = vi.fn();
    const { sendMessage, RetryNotAllowedError } = await load([inbound(HOUR), failedRow({ tenant_id: "tenant-2" }), failedRow({ id: "failed-2", conversation_id: "conv-2" })], { sendMessage: send });
    for (const id of ["failed-1", "failed-2"]) {
      await expect(sendMessage({ tenantId: "tenant-1", conversationId: "conv-1", content: "", author: human, retryMessageId: id })).rejects.toBeInstanceOf(RetryNotAllowedError);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("retry is refused for a row with attachments or a non-retryable code, and the row stays failed", async () => {
    const send = vi.fn();
    const { fake, sendMessage, RetryNotAllowedError } = await load(
      [inbound(HOUR), failedRow({ attachments: [{ type: "image" }] }), failedRow({ id: "failed-2", error: "[131047] window" }), failedRow({ id: "failed-3", error: "no code" })],
      { sendMessage: send }
    );
    for (const id of ["failed-1", "failed-2", "failed-3"]) {
      await expect(sendMessage({ tenantId: "tenant-1", conversationId: "conv-1", content: "", author: human, retryMessageId: id })).rejects.toBeInstanceOf(RetryNotAllowedError);
    }
    expect(send).not.toHaveBeenCalled();
    expect(fake.tables.messages.filter((m) => m.status === "failed")).toHaveLength(3);
  });

  it("the draft path is unchanged: a draft is flipped and sent", async () => {
    const send = vi.fn().mockResolvedValue({ providerMessageId: "wamid.d", sentAt: new Date().toISOString() });
    const { fake, sendMessage } = await load([inbound(HOUR), { id: "draft-1", tenant_id: "tenant-1", conversation_id: "conv-1", direction: "outbound", status: "draft", content_text: "drafted" }], { sendMessage: send });
    const r = await sendMessage({ tenantId: "tenant-1", conversationId: "conv-1", content: "drafted", author: human, fromDraftMessageId: "draft-1" });
    expect(r).toMatchObject({ messageId: "draft-1", status: "sent" });
    expect(fake.tables.messages.find((m) => m.id === "draft-1")!.status).toBe("sent");
  });
});
