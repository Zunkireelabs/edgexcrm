import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { createHmac } from "crypto";
import type { NextRequest } from "next/server";

// EDGEX-280: Chatwoot's contact_updated has no inbox id, so the route finds the channels by account id,
// verifies the signature against each channel's own secret, and only then applies the update.

const mocks = vi.hoisted(() => ({ createServiceClient: vi.fn(), apply: vi.fn(), likes: [] as string[] }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: mocks.createServiceClient }));
vi.mock("@/lib/inbox/process-inbound", () => ({ processInboundEventsByIds: vi.fn() }));
vi.mock("@/lib/inbox/website-chat/contact-updated", () => ({ applyChatwootContactUpdate: mocks.apply }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

let enc: (s: string) => string;
const SECRET = "secret-one";

const contactUpdated = (over: Record<string, unknown> = {}) => ({
  event: "contact_updated",
  id: 77,
  name: "Asha Rai",
  email: null,
  phone_number: "+9779800000000",
  custom_attributes: { country: "UK" },
  account: { id: 3, name: "x" },
  changed_attributes: [{ name: [handleName(), "Asha Rai"] }],
  ...over,
});
function handleName() { return "bold-fog-123"; }

function signed(payload: unknown, secret = SECRET): NextRequest {
  const rawBody = JSON.stringify(payload);
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = `sha256=${createHmac("sha256", secret).update(`${ts}.${rawBody}`).digest("hex")}`;
  return new Request("http://localhost/api/webhooks/chatwoot", {
    method: "POST",
    headers: { "content-type": "application/json", "x-chatwoot-timestamp": ts, "x-chatwoot-signature": sig },
    body: rawBody,
  }) as unknown as NextRequest;
}

function db(channels: { id: string; tenant_id: string; secret: string }[]) {
  return {
    from: () => {
      const chain: Record<string, unknown> = {
        select: () => chain,
        eq: () => chain,
        like: (_c: string, pattern: string) => (mocks.likes.push(pattern), chain),
        then: (res: (v: unknown) => unknown) =>
          Promise.resolve({ data: channels.map((c) => ({ id: c.id, tenant_id: c.tenant_id, provider: "chatwoot", status: "active", meta: { webhook_secret_enc: enc(c.secret) } })), error: null }).then(res),
      };
      return chain;
    },
  };
}

async function post(req: NextRequest) {
  const { POST } = await import("./route");
  return POST(req);
}

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.likes.length = 0;
  process.env.INBOX_CHATWOOT_ENABLED = "true";
  process.env.INBOX_TOKEN_ENC_KEY = "a".repeat(64);
  enc = (await import("@/lib/inbox/crypto")).encryptToken;
});
afterEach(() => {
  delete process.env.INBOX_CHATWOOT_ENABLED;
  delete process.env.INBOX_TOKEN_ENC_KEY;
});

describe("chatwoot webhook: contact_updated", () => {
  it("applies a correctly signed update to the channel whose secret matches, looked up by account id", async () => {
    mocks.createServiceClient.mockResolvedValue(db([{ id: "ch-other", tenant_id: "t9", secret: "someone-else" }, { id: "ch1", tenant_id: "t1", secret: SECRET }]));
    const res = await post(signed(contactUpdated()));
    expect(res.status).toBe(200);
    expect(mocks.likes).toEqual(["3:%"]);
    expect(mocks.apply).toHaveBeenCalledTimes(1);
    expect(mocks.apply).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ id: "ch1", tenant_id: "t1" }), {
      accountId: "3", contactId: "77", name: "Asha Rai", email: null, phone: "+9779800000000", country: "UK",
    });
  });

  it("a wrong signature, or no channel for the account, is the same 401 and applies nothing", async () => {
    mocks.createServiceClient.mockResolvedValue(db([{ id: "ch1", tenant_id: "t1", secret: SECRET }]));
    expect((await post(signed(contactUpdated(), "forged"))).status).toBe(401);
    mocks.createServiceClient.mockResolvedValue(db([]));
    expect((await post(signed(contactUpdated()))).status).toBe(401);
    expect(mocks.apply).not.toHaveBeenCalled();
  });

  it("an account id that is not a number never reaches the lookup", async () => {
    mocks.createServiceClient.mockResolvedValue(db([{ id: "ch1", tenant_id: "t1", secret: SECRET }]));
    expect((await post(signed(contactUpdated({ account: { id: "3:%" } })))).status).toBe(401);
    expect(mocks.likes).toEqual([]);
  });
});
