// EDGEX-314: a campaign goes out under its typed From name, and waits when the sender settings cannot be read.
import { describe, it, expect, vi, beforeEach } from "vitest";

type Row = Record<string, unknown>;
let rows: Row[];
const writes: Row[] = [];
let settings: { data: Row | null; error: { message: string } | null };
const sent = vi.hoisted(() => vi.fn<(msg: { from: string; html: string }) => { data: { id: string }; error: null }>(() => ({ data: { id: "p1" }, error: null })));

/** Reads of email_messages return `rows`; every update is recorded. */
function from(table: string) {
  const q = {
    select: () => q,
    eq: () => q,
    in: () => q,
    update: (p: Row) => (writes.push(p), q),
    maybeSingle: async () => (table === "tenant_email_settings" ? settings : { data: null, error: null }),
    then: (ok: (v: { data: Row[]; error: null }) => unknown) => Promise.resolve({ data: rows, error: null }).then(ok),
  };
  return q;
}

vi.mock("@/lib/supabase/scoped", () => ({ scopedClientForTenant: async () => ({ from }) }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: async () => ({ from }) }));
vi.mock("./suppression", () => ({ loadSuppressedEmails: async () => new Set(), normalizeEmail: (e: string) => e }));
vi.mock("./cap", () => ({ getDailyCapStatus: async () => ({ dailyCap: 100, sentToday: 0, remaining: 100 }) }));
vi.mock("./env-guard", () => ({ applyEmailEnvGuard: (to: string, subject: string) => ({ to, subject }) }));
vi.mock("./unsubscribe", () => ({
  getOrCreateUnsubscribeToken: async () => "tok",
  unsubscribeUrl: () => "https://x.test/u/tok",
  injectUnsubscribe: (body: string, _url: string, s: { orgName: string }) => `${body}<footer>${s.orgName}</footer>`,
}));
vi.mock("./reply-capture", () => ({
  provisionBulkReplyCapture: async () => new Map(),
  finalizeBulkReplyCapture: async () => {},
  parseFromHeader: () => ({ address: "a@x.test", name: "n" }),
}));
vi.mock("./transport", () => ({ getEmailTransportMode: () => "stub", sendStubEmail: sent }));

import { sendQueuedEmailBatch } from "./send";

const READ_ERROR = { data: null, error: { message: "connection lost" } };
const campaign = (fromName?: string | null) => sendQueuedEmailBatch("t", ["m1"], { capCaller: "blast", fromName });
const email = () => sent.mock.calls[0][0];

beforeEach(() => {
  rows = [{ id: "m1", to_email: "lead@x.test", subject: "Hi", body_html: "<p>Hi</p>", status: "queued", attempt_count: 0, lead_id: null }];
  writes.length = 0;
  sent.mockClear();
  settings = { data: { from_name: "Acme Study", from_address: "hello@acme.test", domain_verified: true }, error: null };
});

describe("campaign sender", () => {
  it("is From the typed name, with the company still named in the footer", async () => {
    await campaign("Priya");
    expect(email().from).toBe("Priya <hello@acme.test>");
    expect(email().html).toContain("<footer>Acme Study</footer>");
  });

  it.each([null, ""])("uses the company name when none is typed (%j)", async (fromName) => {
    await campaign(fromName);
    expect(email().from).toBe("Acme Study <hello@acme.test>");
  });

  it("throws on a failed settings read, sending and changing nothing", async () => {
    settings = READ_ERROR;
    await expect(campaign("Priya")).rejects.toThrow("connection lost");
    expect(sent).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });

  it("still sends with the fallback when there is no settings row", async () => {
    settings = { data: null, error: null };
    await expect(campaign()).resolves.toMatchObject({ sent: 1 });
    expect(email().from).toMatch(/^EdgeX </);
  });

  it("leaves Outreach and one-to-one sends on the fallback when the read fails", async () => {
    settings = READ_ERROR;
    await expect(sendQueuedEmailBatch("t", ["m1"])).resolves.toMatchObject({ sent: 1 });
    expect(email().from).toMatch(/^EdgeX </);
  });
});
