import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { AuthContext } from "@/lib/api/auth";

// handleCompanySend — a one-off email sent from the tenant's verified company address
// (POST /api/v1/email/send with from_account_id "company"). All collaborators are mocked or
// faked in memory: no database, no network.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

const resolveSenderMock = vi.fn();
const resolveNoReplyMock = vi.fn();
const scopedClientMock = vi.fn();
const shouldRestrictMock = vi.fn(() => false);
const leadVisibleMock = vi.fn(async () => true);
const loadSuppressedMock = vi.fn(async (...args: unknown[]) => {
  void args;
  return new Set<string>();
});
const resendSendMock = vi.fn();
const emitEventMock = vi.fn(async (args: unknown) => {
  void args;
  return "evt-1";
});

vi.mock("./sender", () => ({ resolveVerifiedCompanySender: (...a: unknown[]) => resolveSenderMock(...a) }));
vi.mock("./no-reply-sender", () => ({ resolveNoReplySender: (...a: unknown[]) => resolveNoReplyMock(...a) }));
vi.mock("@/lib/supabase/scoped", () => ({ scopedClient: (...a: unknown[]) => scopedClientMock(...a) }));
vi.mock("@/lib/api/permissions", () => ({ shouldRestrictToSelf: () => shouldRestrictMock() }));
vi.mock("@/lib/leads/branch-membership", () => ({ shouldLeadBeVisibleToAssignee: () => leadVisibleMock() }));
vi.mock("@/lib/api/audit", () => ({ emitEvent: (a: unknown) => emitEventMock(a) }));
vi.mock("./index", () => ({
  getResendClient: () => ({ emails: { send: (p: unknown) => resendSendMock(p) } }),
}));
const userNames: Record<string, string> = {};
// active tenant_users of tenant-a (the EDGEX-214 sign-as check reads db.raw()).
const ACTIVE_MEMBERS = new Set(["user-1", "11111111-aaaa-4aaa-8aaa-111111111111"]);
vi.mock("@/lib/supabase/queries", () => ({
  resolveUserNames: async (ids: string[]) => new Map(ids.filter((i) => userNames[i]).map((i) => [i, userNames[i]])),
}));
const companyBrand = { brand: { name: "Admizz Education", logoUrl: "https://cdn.example.com/company-logo.png", color: "#123456", accent: "#ABCDEF", helpEmail: "hello@admizz.com", footerStyle: "education" as const }, mailingAddress: "Putalisadak, Kathmandu" };
vi.mock("./template-brand", () => ({ resolveCompanyTemplateBrand: async () => companyBrand }));
vi.mock("./outbound/rate-limit", () => ({ acquireResendRateLimitSlot: async () => {} }));
vi.mock("./outbound/suppression", () => ({
  normalizeEmail: (e: string) => e.trim().toLowerCase(),
  loadSuppressedEmails: (...a: unknown[]) => loadSuppressedMock(...a),
}));

const AUTH = {
  userId: "user-1",
  email: "manish@admizz.com",
  tenantId: "tenant-a",
  role: "counselor",
  industryId: "education_consultancy",
  permissions: {},
} as unknown as AuthContext;

const SENDER = {
  from: "Admizz Education <hello@mail.admizz.com>",
  address: "hello@mail.admizz.com",
  name: "Admizz Education",
  replyTo: "hello@admizz.com",
};

const NO_REPLY = {
  sender: {
    from: "Admizz Education <no-reply@mail.admizz.com>",
    address: "no-reply@mail.admizz.com",
    name: "Admizz Education",
    replyTo: "hello@admizz.com",
  },
  brand: {
    name: "Admizz Education",
    logoUrl: "https://cdn.example.com/admizz-logo.png",
    color: "#0D1282",
    accent: "#FDED22",
    helpEmail: "hello@admizz.com",
    footerStyle: "education" as const,
  },
};

interface FakeDbCfg {
  tenantInboundEnabled?: boolean;
  lead?: Row | null;
  contact?: Row | null;
  replyThread?: Row | null;
  /** Does the reply thread already hold an outbound message sent via Resend? */
  priorCompanyEmail?: boolean;
  failAddressInsert?: boolean;
  /** The lead's most recent application (for the ready-made email placeholders). */
  application?: Row | null;
}

/** A chainable in-memory stand-in for the scoped Supabase client that records every call in order. */
function fakeDb(cfg: FakeDbCfg = {}) {
  const log: { table: string; op: string; payload?: Row; filters: [string, unknown][] }[] = [];
  let seq = 0;

  const db = {
    raw: () => ({
      from: (t: string) => {
        let id = "";
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const q: any = {
          select: () => q, is: () => q,
          eq: (c: string, v: string) => (c === "user_id" && (id = v), q),
          maybeSingle: async () => ({ data: t === "tenant_users" && ACTIVE_MEMBERS.has(id) ? { user_id: id } : null, error: null }),
        };
        return q;
      },
    }),
    from(table: string) {
      const st = { table, op: "select", payload: undefined as Row | undefined, filters: [] as [string, unknown][] };
      const done = (single: boolean) => {
        log.push({ table, op: st.op, payload: st.payload, filters: st.filters });
        const key = `${table}.${st.op}`;
        switch (key) {
          case "tenant_email_settings.select":
            return { data: { inbound_enabled: cfg.tenantInboundEnabled ?? false }, error: null };
          case "leads.select":
            return { data: cfg.lead === undefined ? { first_name: "Art", last_name: "Dutta" } : cfg.lead, error: null };
          case "applications.select":
            return { data: cfg.application ?? null, error: null };
          case "contacts.select":
            return { data: cfg.contact ?? null, error: null };
          case "email_threads.select":
            return { data: cfg.replyThread ?? null, error: null };
          case "emails.select":
            return { data: cfg.priorCompanyEmail ? { id: "prior-email" } : null, error: null };
          case "inbound_addresses.insert":
            return cfg.failAddressInsert
              ? { data: null, error: { message: "boom" } }
              : { data: { id: `addr-${++seq}` }, error: null };
          case "email_threads.insert":
            return { data: { id: `thread-${++seq}` }, error: null };
          case "emails.insert":
            return { data: { id: `email-${++seq}` }, error: null };
          default:
            void single;
            return { data: null, error: null };
        }
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const b: any = {
        select: () => b,
        insert: (p: Row) => ((st.op = "insert"), (st.payload = p), b),
        update: (p: Row) => ((st.op = "update"), (st.payload = p), b),
        delete: () => ((st.op = "delete"), b),
        eq: (c: string, v: unknown) => (st.filters.push([c, v]), b),
        is: (c: string, v: unknown) => (st.filters.push([c, v]), b),
        limit: () => b,
        order: () => b,
        single: async () => done(true),
        maybeSingle: async () => done(false),
        then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(done(false)).then(res, rej),
      };
      return b;
    },
  };
  return { db, log };
}

const ENV_KEYS = [
  "EMAIL_TRANSPORT",
  "EMAIL_OUTBOUND_SANDBOX",
  "EMAIL_TEST_RECIPIENTS",
  "EDGEX_INBOUND_ENABLED",
  "INBOUND_TOKEN_SECRET",
  "INBOUND_EMAIL_DOMAINS",
  "INBOUND_ENV_MARKER",
] as const;
const SAVED: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV_KEYS) SAVED[k] = process.env[k];
  process.env.EMAIL_TRANSPORT = "resend";
  process.env.EMAIL_OUTBOUND_SANDBOX = "false";
  delete process.env.EMAIL_TEST_RECIPIENTS;
  delete process.env.EDGEX_INBOUND_ENABLED;
  process.env.INBOUND_TOKEN_SECRET = "test-secret";
  process.env.INBOUND_EMAIL_DOMAINS = "edgex.zunkireelabs.com";
  process.env.INBOUND_ENV_MARKER = "s";

  resolveSenderMock.mockReset().mockResolvedValue(SENDER);
  resolveNoReplyMock.mockReset().mockResolvedValue(NO_REPLY);
  scopedClientMock.mockReset();
  shouldRestrictMock.mockReset().mockReturnValue(false);
  leadVisibleMock.mockReset().mockResolvedValue(true);
  loadSuppressedMock.mockReset().mockResolvedValue(new Set());
  resendSendMock.mockReset().mockResolvedValue({ data: { id: "resend-msg-1" }, error: null });
  emitEventMock.mockClear();
});

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (SAVED[k] === undefined) delete process.env[k];
    else process.env[k] = SAVED[k];
  }
});

async function run(body: Row, cfg: FakeDbCfg = {}, auth: AuthContext = AUTH) {
  const { db, log } = fakeDb(cfg);
  scopedClientMock.mockResolvedValue(db);
  const { handleCompanySend } = await import("./company-send");
  const res = await handleCompanySend(auth, {
    from_account_id: "company",
    to: ["art@gmail.com"],
    subject: "Hello {{first_name}}",
    body_html: "<p>Hi {{first_name}} {{last_name}}</p>",
    lead_id: "lead-1",
    ...body,
  });
  return { res, json: await res.json(), log };
}

describe("handleCompanySend — availability", () => {
  it("refuses with 400 when the tenant has no verified company sender, and sends nothing", async () => {
    resolveSenderMock.mockResolvedValue(null);
    const { res, json } = await run({});
    expect(res.status).toBe(400);
    expect(json.error.code).toBe("COMPANY_SENDER_UNAVAILABLE");
    expect(resendSendMock).not.toHaveBeenCalled();
  });
});

describe("handleCompanySend — inbound OFF (today's prod): behaves like the company sender always did", () => {
  it("sends from the company address with the tenant Reply-To, then records the thread + email AFTER the send", async () => {
    const { res, json, log } = await run({});
    expect(res.status).toBe(200);
    expect(json.data).toMatchObject({ gmail_message_id: null });

    expect(resendSendMock).toHaveBeenCalledTimes(1);
    const sent = resendSendMock.mock.calls[0][0];
    expect(sent.from).toBe("Admizz Education <hello@mail.admizz.com>");
    expect(sent.to).toEqual(["art@gmail.com"]);
    expect(sent.replyTo).toBe("hello@admizz.com");
    expect(sent.subject).toBe("Hello Art"); // merge field filled
    expect(sent.html).toBe("<p>Hi Art Dutta</p>");
    expect(sent.headers).toBeUndefined(); // 1:1 mail: no bulk/unsubscribe headers

    // nothing inbound was minted
    expect(log.some((c) => c.table === "inbound_addresses")).toBe(false);

    const thread = log.find((c) => c.table === "email_threads" && c.op === "insert")!;
    expect(thread.payload).toMatchObject({
      provider: "edgex_native",
      connected_email_account_id: null,
      lead_id: "lead-1",
      message_count: 1,
    });
    const email = log.find((c) => c.table === "emails" && c.op === "insert")!;
    expect(email.payload).toMatchObject({
      provider: "resend",
      provider_message_id: "resend-msg-1",
      direction: "outbound",
      from_email: "hello@mail.admizz.com",
      from_name: "Admizz Education",
      sender_user_id: "user-1",
      connected_email_account_id: null,
      gmail_message_id: null,
    });
    expect(emitEventMock).toHaveBeenCalledWith(expect.objectContaining({ type: "email.sent" }));
  });

  it("every column that is STILL NOT NULL in the database (migrations 025 + 191) is non-null in the emails row", async () => {
    // emails.rfc_message_id is NOT NULL and was never relaxed — a null here would make the insert fail AFTER the
    // email was delivered (the user sees an error, retries, and the lead gets it twice). A fake db can't enforce
    // constraints, so this pins them: direction, from_email, thread_id, rfc_message_id, to/cc/bcc/rfc_references.
    const { log } = await run({});
    const row = log.find((c) => c.table === "emails" && c.op === "insert")!.payload!;
    for (const col of ["thread_id", "direction", "from_email", "rfc_message_id", "to_emails", "cc_emails", "bcc_emails", "rfc_references", "provider"]) {
      expect(row[col], `emails.${col} must not be null`).not.toBeNull();
      expect(row[col], `emails.${col} must be set`).not.toBeUndefined();
    }
    expect(row.rfc_message_id).toBe("<resend-msg-1@resend.edgex.invalid>");
  });

  it("stub transport (stage) never calls Resend but still records the email", async () => {
    process.env.EMAIL_TRANSPORT = "stub";
    const { res, log } = await run({});
    expect(res.status).toBe(200);
    expect(resendSendMock).not.toHaveBeenCalled();
    const email = log.find((c) => c.table === "emails" && c.op === "insert")!;
    expect(String(email.payload!.provider_message_id)).toMatch(/^stub_/);
  });
});

describe("handleCompanySend — inbound ON: replies come back into EdgeX", () => {
  beforeEach(() => {
    process.env.EDGEX_INBOUND_ENABLED = "true";
  });

  it("creates the thread + a reply token BEFORE sending and uses the EdgeX address as Reply-To", async () => {
    const { res, log } = await run({}, { tenantInboundEnabled: true });
    expect(res.status).toBe(200);

    const sent = resendSendMock.mock.calls[0][0];
    expect(sent.replyTo).toMatch(/^"Admizz Education" <reply\+s[0-9a-f]{42}@edgex\.zunkireelabs\.com>$/);
    expect(sent.replyTo).not.toContain("hello@admizz.com");

    const threadInsert = log.findIndex((c) => c.table === "email_threads" && c.op === "insert");
    const addrInsert = log.findIndex((c) => c.table === "inbound_addresses" && c.op === "insert");
    const threadFinalize = log.findIndex((c) => c.table === "email_threads" && c.op === "update");
    expect(threadInsert).toBeGreaterThanOrEqual(0);
    expect(addrInsert).toBeGreaterThan(threadInsert);
    expect(threadFinalize).toBeGreaterThan(addrInsert); // finalised after the send

    expect(log[addrInsert].payload).toMatchObject({ kind: "thread", verb: "reply", thread_id: "thread-1" });
    // the token in the address is the one that was stored
    expect(sent.replyTo).toContain(String(log[addrInsert].payload!.token));
    expect(log[threadInsert].payload).toMatchObject({ message_count: 0, provider: "edgex_native" });
  });

  it("falls back to the tenant Reply-To (and still sends) when the tenant has inbound switched off", async () => {
    const { res, log } = await run({}, { tenantInboundEnabled: false });
    expect(res.status).toBe(200);
    expect(resendSendMock.mock.calls[0][0].replyTo).toBe("hello@admizz.com");
    expect(log.some((c) => c.table === "inbound_addresses")).toBe(false);
  });

  it("when minting fails it cleans up, still sends, and uses the tenant Reply-To", async () => {
    const { res, log } = await run({}, { tenantInboundEnabled: true, failAddressInsert: true });
    expect(res.status).toBe(200);
    expect(resendSendMock.mock.calls[0][0].replyTo).toBe("hello@admizz.com");
    // the provisional thread made before the failed token insert was deleted
    expect(log.some((c) => c.table === "email_threads" && c.op === "delete")).toBe(true);
    // and the email is still recorded on a (fresh) thread
    expect(log.some((c) => c.table === "emails" && c.op === "insert")).toBe(true);
  });

  it("when the provider rejects the send, the provisional thread + token are removed and nothing is recorded", async () => {
    resendSendMock.mockResolvedValue({ data: null, error: { name: "validation_error", message: "bad" } });
    const { res, log } = await run({}, { tenantInboundEnabled: true });
    expect(res.status).toBe(503);
    expect(log.some((c) => c.table === "inbound_addresses" && c.op === "delete")).toBe(true);
    expect(log.some((c) => c.table === "email_threads" && c.op === "delete")).toBe(true);
    expect(log.some((c) => c.table === "emails" && c.op === "insert")).toBe(false);
    expect(emitEventMock).not.toHaveBeenCalled();
  });
});

describe("handleCompanySend — safety nets", () => {
  it("never emails a suppressed (unsubscribed / bounced) address", async () => {
    loadSuppressedMock.mockResolvedValue(new Set(["art@gmail.com"]));
    const { res, json } = await run({});
    expect(res.status).toBe(422);
    expect(json.error.code).toBe("RECIPIENT_SUPPRESSED");
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it("fails closed when the suppression check itself errors", async () => {
    loadSuppressedMock.mockRejectedValue(new Error("db down"));
    const { res } = await run({});
    expect(res.status).toBe(503);
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it("sandbox: redirects to the test recipients, drops cc/bcc, prefixes the subject — but records the real recipient and original subject", async () => {
    process.env.EMAIL_OUTBOUND_SANDBOX = "true";
    process.env.EMAIL_TEST_RECIPIENTS = "qa@zunkireelabs.com";
    const { res, log } = await run({ cc: ["boss@admizz.com"], bcc: ["audit@admizz.com"] });
    expect(res.status).toBe(200);

    const sent = resendSendMock.mock.calls[0][0];
    expect(sent.to).toEqual(["qa@zunkireelabs.com"]);
    expect(sent.cc).toBeUndefined();
    expect(sent.bcc).toBeUndefined();
    expect(sent.subject).toMatch(/^\[SANDBOX intended: art@gmail\.com\] /);

    const email = log.find((c) => c.table === "emails" && c.op === "insert")!;
    expect(email.payload!.to_emails).toEqual(["art@gmail.com"]);
    expect(email.payload!.subject).toBe("Hello Art");
  });

  it("sandbox with no test recipients configured refuses rather than mailing a real person", async () => {
    process.env.EMAIL_OUTBOUND_SANDBOX = "true";
    delete process.env.EMAIL_TEST_RECIPIENTS;
    const { res } = await run({});
    expect(res.status).toBe(503);
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it("rejects an invalid address and more than 10 recipients", async () => {
    const bad = await run({ to: ["not-an-email"] });
    expect(bad.res.status).toBe(422);
    const many = await run({ to: Array.from({ length: 11 }, (_, i) => `p${i}@x.com`) });
    expect(many.res.status).toBe(422);
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it('accepts "Name <addr>" pasted from a mail client', async () => {
    const { res } = await run({ to: ["Art Dutta <art@gmail.com>"] });
    expect(res.status).toBe(200);
    expect(resendSendMock.mock.calls[0][0].to).toEqual(["art@gmail.com"]);
  });
});

describe("handleCompanySend — who may send to which lead", () => {
  it("403s an own-scope user on a lead they cannot see, and sends nothing", async () => {
    shouldRestrictMock.mockReturnValue(true);
    leadVisibleMock.mockResolvedValue(false);
    const { res } = await run({});
    expect(res.status).toBe(403);
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it("404s a lead that does not exist in this tenant", async () => {
    const { res } = await run({}, { lead: null });
    expect(res.status).toBe(404);
    expect(resendSendMock).not.toHaveBeenCalled();
  });
});

describe("handleCompanySend — replying on a thread", () => {
  const REPLY = { thread_id: "t-1", in_reply_to: "<abc@lead.mail>", references: ["<x@y>"] };

  it("refuses a thread that belongs to someone's connected Gmail", async () => {
    const { res, json } = await run(
      { reply_context: REPLY },
      { replyThread: { id: "t-1", message_count: 2, lead_id: "lead-1", contact_id: null, connected_email_account_id: "acct-9" } },
    );
    expect(res.status).toBe(400);
    expect(json.error.code).toBe("REPLY_ACCOUNT_MISMATCH");
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it("refuses a no-account thread that the company address never wrote on (e.g. a personal BCC thread)", async () => {
    const { res, json } = await run(
      { reply_context: REPLY },
      { replyThread: { id: "t-1", message_count: 2, lead_id: "lead-1", contact_id: null, connected_email_account_id: null }, priorCompanyEmail: false },
    );
    expect(res.status).toBe(400);
    expect(json.error.code).toBe("REPLY_ACCOUNT_MISMATCH");
  });

  it("replies on a company-started thread: same thread, counter bumped, threading headers sent", async () => {
    const { res, json, log } = await run(
      { reply_context: REPLY, subject: "Re: Hello", lead_id: undefined },
      { replyThread: { id: "t-1", message_count: 2, lead_id: "lead-1", contact_id: null, connected_email_account_id: null }, priorCompanyEmail: true },
    );
    expect(res.status).toBe(200);
    expect(json.data.thread_id).toBe("t-1");

    const sent = resendSendMock.mock.calls[0][0];
    expect(sent.headers).toEqual({ "In-Reply-To": "<abc@lead.mail>", References: "<x@y>" });

    expect(log.some((c) => c.table === "email_threads" && c.op === "insert")).toBe(false);
    const upd = log.find((c) => c.table === "email_threads" && c.op === "update")!;
    expect(upd.payload).toMatchObject({ message_count: 3 });
    expect(upd.filters).toContainEqual(["id", "t-1"]);
  });

  it("never puts our own synthetic Message-ID on the wire when replying to a previous company-sender message", async () => {
    const synthetic = "<resend-prev@resend.edgex.invalid>";
    const { res } = await run(
      { reply_context: { thread_id: "t-1", in_reply_to: synthetic, references: ["<real@lead.mail>", synthetic] }, subject: "Re: Hello", lead_id: undefined },
      { replyThread: { id: "t-1", message_count: 1, lead_id: "lead-1", contact_id: null, connected_email_account_id: null }, priorCompanyEmail: true },
    );
    expect(res.status).toBe(200);
    const sent = resendSendMock.mock.calls[0][0];
    expect(sent.headers).toEqual({ References: "<real@lead.mail>" }); // no In-Reply-To, synthetic reference dropped
  });
});

describe("handleCompanySend — the light branded look for a REPLY (reply_style)", () => {
  const REPLY = { thread_id: "t-1", in_reply_to: "<abc@lead.mail>", references: ["<x@y>"] };
  const THREAD = { replyThread: { id: "t-1", message_count: 2, lead_id: "lead-1", contact_id: null, connected_email_account_id: null }, priorCompanyEmail: true };
  const reply = (over: Row = {}, cfg: FakeDbCfg = THREAD) => run({ reply_context: REPLY, subject: "Re: Hello", ...over }, cfg);

  beforeEach(() => { userNames["user-1"] = "Manish Sharma"; });
  afterEach(() => { delete userNames["user-1"]; });

  it("branded: small logo, the typed message, the sender's signature and a thin footer; plain-text part too; no banner / heading / button", async () => {
    const { res, log } = await reply({ reply_style: "branded" });
    expect(res.status).toBe(200);
    const sent = resendSendMock.mock.calls[0][0];
    expect(sent.html).toContain("https://cdn.example.com/company-logo.png"); // the SERVER's logo
    expect(sent.html).toContain("Hi Art Dutta");
    expect(sent.html).toContain("Manish Sharma");
    expect(sent.html).toContain("hello@admizz.com");
    expect(sent.html).not.toContain("Putalisadak, Kathmandu"); // EDGEX-237: the address is not printed in the reply footer
    expect(sent.text).not.toContain("Putalisadak");
    expect(sent.html).not.toMatch(/<svg|data:|<h1|email-assets\/banner|\{\{/);
    expect(sent.text).toContain("Hi Art Dutta");
    expect(sent.text).toContain("Manish Sharma");
    // threading + reply-capture headers unchanged, and the thread stores what was TYPED
    expect(sent.headers).toEqual({ "In-Reply-To": "<abc@lead.mail>", References: "<x@y>" });
    expect(log.find((l) => l.table === "emails" && l.op === "insert")!.payload!.body_html).toBe("<p>Hi Art Dutta</p>");
  });

  it("absent or plain reply_style is byte-identical to today: the typed message only, no text part", async () => {
    for (const over of [{}, { reply_style: "plain" }, { reply_style: null }]) {
      resendSendMock.mockClear();
      const { res } = await reply(over);
      expect(res.status).toBe(200);
      const sent = resendSendMock.mock.calls[0][0];
      expect(sent.html).toBe("<p>Hi Art Dutta</p>");
      expect("text" in sent).toBe(false);
    }
  });

  it("the brand never comes from the request body", async () => {
    await reply({ reply_style: "branded", brand: { name: "Evil Corp", logoUrl: "https://evil.example/x.png", color: "#FF0000" }, logo_url: "https://evil.example/y.png" });
    const sent = resendSendMock.mock.calls[0][0];
    expect(sent.html).not.toMatch(/Evil|evil\.example|#FF0000/i);
    expect(sent.html).toContain("https://cdn.example.com/company-logo.png");
  });

  it("only a reply gets it: a new email with reply_style branded stays plain", async () => {
    const { res } = await run({ reply_style: "branded" });
    expect(res.status).toBe(200);
    expect(resendSendMock.mock.calls[0][0].html).toBe("<p>Hi Art Dutta</p>");
  });

  it("a non-education tenant stays plain even when asked", async () => {
    const other = { ...AUTH, industryId: "construction" } as unknown as AuthContext;
    const { db } = fakeDb(THREAD);
    scopedClientMock.mockResolvedValue(db);
    const { handleCompanySend } = await import("./company-send");
    const res = await handleCompanySend(other, { from_account_id: "company", to: ["a@b.com"], subject: "Re: s", body_html: "<p>x</p>", reply_context: REPLY, reply_style: "branded" });
    expect(res.status).toBe(200);
    expect(resendSendMock.mock.calls[0][0].html).toBe("<p>x</p>");
  });

  it("422 for an unknown reply_style, and nothing is sent", async () => {
    const { res } = await reply({ reply_style: "fancy" });
    expect(res.status).toBe(422);
    expect(resendSendMock).not.toHaveBeenCalled();
  });
});

describe("handleCompanySend — the no-reply sender (branded layout)", () => {
  const noReply = (body: Row = {}, cfg: FakeDbCfg = {}) => run({ from_account_id: "no-reply", ...body }, cfg);

  it("refuses with 400 when the tenant has no no-reply address set up, and sends nothing", async () => {
    resolveNoReplyMock.mockResolvedValue(null);
    const { res, json } = await noReply();
    expect(res.status).toBe(400);
    expect(json.error.code).toBe("NO_REPLY_SENDER_UNAVAILABLE");
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it("sends from the no-reply address, with the tenant Reply-To (the team mailbox)", async () => {
    const { res } = await noReply();
    expect(res.status).toBe(200);
    const sent = resendSendMock.mock.calls[0][0];
    expect(sent.from).toBe("Admizz Education <no-reply@mail.admizz.com>");
    expect(sent.replyTo).toBe("hello@admizz.com");
    expect(sent.to).toEqual(["art@gmail.com"]);
    expect(sent.subject).toBe("Hello Art"); // merge field filled
  });

  it("wraps the typed message in the branded layout: logo first, the message (name filled in), then the footer", async () => {
    await noReply();
    const html: string = resendSendMock.mock.calls[0][0].html;
    expect(html.startsWith("<!DOCTYPE html>")).toBe(true);
    const logo = html.indexOf("https://cdn.example.com/admizz-logo.png");
    const msg = html.indexOf("<p>Hi Art Dutta</p>");
    const footer = html.indexOf("Have questions? Get in touch or email");
    expect(logo).toBeGreaterThan(-1);
    expect(msg).toBeGreaterThan(logo);
    expect(footer).toBeGreaterThan(msg);
    expect(html).toContain("#0D1282");
    expect(html).toContain('href="mailto:hello@admizz.com"');
    expect(html).not.toContain("Need help? Write to"); // EDGEX-237: Admizz wording
    expect(html).toContain("You received this email because you");
    expect(html).not.toContain("{{first_name}}"); // merge fields are filled BEFORE the wrap
  });

  it("records what was TYPED (not the wrapped email) on the thread, from the no-reply address, after the send", async () => {
    const { log } = await noReply();
    const email = log.find((c) => c.table === "emails" && c.op === "insert")!;
    expect(email.payload).toMatchObject({
      provider: "resend",
      from_email: "no-reply@mail.admizz.com",
      from_name: "Admizz Education",
      body_html: "<p>Hi Art Dutta</p>",
      connected_email_account_id: null,
    });
    expect(String(email.payload!.body_html)).not.toContain("<!DOCTYPE");
    expect(emitEventMock).toHaveBeenCalledWith(
      expect.objectContaining({ type: "email.sent", payload: expect.objectContaining({ from_account_id: "no-reply" }) }),
    );
  });

  it("cannot be used to REPLY to a message: refused before anything is read or sent", async () => {
    const { res, json } = await noReply({ reply_context: { thread_id: "thread-9" } });
    expect(res.status).toBe(422);
    expect(JSON.stringify(json)).toContain("can't be used to reply");
    expect(resendSendMock).not.toHaveBeenCalled();
    expect(scopedClientMock).not.toHaveBeenCalled();
  });

  it("the plain company sender is unchanged: no layout, and the no-reply resolver is never consulted", async () => {
    const { res } = await run({});
    expect(res.status).toBe(200);
    expect(resendSendMock.mock.calls[0][0].html).toBe("<p>Hi Art Dutta</p>");
    expect(resendSendMock.mock.calls[0][0].from).toBe("Admizz Education <hello@mail.admizz.com>");
    expect(resolveNoReplyMock).not.toHaveBeenCalled();
  });

  it("keeps every safety net: a suppressed address is never emailed", async () => {
    loadSuppressedMock.mockResolvedValue(new Set(["art@gmail.com"]));
    const { res, json } = await noReply();
    expect(res.status).toBe(422);
    expect(json.error.code).toBe("RECIPIENT_SUPPRESSED");
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it("keeps the lead rules: an own-scope user cannot send to a lead they cannot see", async () => {
    shouldRestrictMock.mockReturnValue(true);
    leadVisibleMock.mockResolvedValue(false);
    const { res } = await noReply();
    expect(res.status).toBe(403);
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it("sandbox: the wrapped email goes to the test recipients with the prefixed subject, like any other email", async () => {
    process.env.EMAIL_OUTBOUND_SANDBOX = "true";
    process.env.EMAIL_TEST_RECIPIENTS = "qa@zunkireelabs.com";
    const { res } = await noReply();
    expect(res.status).toBe(200);
    const sent = resendSendMock.mock.calls[0][0];
    expect(sent.to).toEqual(["qa@zunkireelabs.com"]);
    expect(sent.html.startsWith("<!DOCTYPE html>")).toBe(true);
  });

  it("when the provider rejects the send, nothing is recorded", async () => {
    resendSendMock.mockResolvedValue({ data: null, error: { name: "validation_error", message: "bad" } });
    const { res, log } = await noReply();
    expect(res.status).toBe(503);
    expect(log.some((c) => c.table === "emails" && c.op === "insert")).toBe(false);
    expect(emitEventMock).not.toHaveBeenCalled();
  });

  it("inbound ON: the layout is still applied and Reply-To points back at EdgeX, exactly like the company sender", async () => {
    process.env.EDGEX_INBOUND_ENABLED = "true";
    const { res } = await noReply({}, { tenantInboundEnabled: true });
    expect(res.status).toBe(200);
    const sent = resendSendMock.mock.calls[0][0];
    expect(sent.replyTo).toMatch(/^"Admizz Education" <reply\+s[0-9a-f]{42}@edgex\.zunkireelabs\.com>$/);
    expect(sent.html.startsWith("<!DOCTYPE html>")).toBe(true);
  });
});

describe("handleCompanySend — ready-made emails (template block)", () => {
  const APP = { university_name: "University of Melbourne", program_name: "Master of IT", country: "Australia", countries: null, intake_term: "February 2027" };
  const tpl = (over: Row = {}) => ({
    email_id: "visa", design: "celebrate", eyebrow: "Visa approved", heading: "Congratulations, {{first_name}}!",
    body_html: "<p>Your visa for {{country}} at {{university}} is approved.</p>", cta_label: "Book a session", cta_url: "https://example.com/book", ...over,
  });
  const send = (template: Row | undefined, cfg: FakeDbCfg = { application: APP }, body: Row = {}) =>
    run({ from_account_id: "no-reply", subject: "Congratulations {{first_name}}", body_html: "<p>x</p>", ...(template ? { template } : {}), ...body }, cfg);

  beforeEach(() => { process.env.NEXT_PUBLIC_APP_URL = "https://app.example.com"; });

  it("happy path: sends html AND a plain-text part, placeholders filled from the lead and its latest application, brand from the server", async () => {
    const { res, log } = await send(tpl());
    expect(res.status).toBe(200);
    const sent = resendSendMock.mock.calls[0][0];
    expect(sent.subject).toBe("Congratulations Art");
    expect(sent.html).toContain("Congratulations, Art!");
    expect(sent.html).toContain("University of Melbourne");
    expect(sent.html).toContain("#0D1282"); // the server's brand, not anything from the request
    expect(sent.html).toContain("https://app.example.com/api/public/email-assets/icon?name=plane");
    expect(sent.html).not.toMatch(/<svg|data:|\{\{/);
    expect(typeof sent.text).toBe("string");
    expect(sent.text).toContain("Congratulations, Art!");
    // what is stored on the thread is the typed message (placeholders filled), not the wrapped layout
    const stored = log.find((l) => l.table === "emails" && l.op === "insert")!.payload!;
    expect(stored.body_html).toBe("<p>Your visa for Australia at University of Melbourne is approved.</p>");
  });

  it("403 for a non-education tenant (either sender) and for a reply; the company sender is allowed for a new email", async () => {
    const other = { ...AUTH, industryId: "construction" } as unknown as AuthContext;
    const { db } = fakeDb({ application: APP });
    scopedClientMock.mockResolvedValue(db);
    const { handleCompanySend } = await import("./company-send");
    for (const from of ["no-reply", "company"]) {
      const r = await handleCompanySend(other, { from_account_id: from, to: ["a@b.com"], subject: "s", body_html: "<p>x</p>", lead_id: "lead-1", template: tpl() });
      expect(r.status).toBe(403);
    }
    const reply = await send(tpl(), { application: APP, replyThread: { id: "th-1", message_count: 1, lead_id: "lead-1", contact_id: null, connected_email_account_id: null }, priorCompanyEmail: true },
      { from_account_id: "company", reply_context: { thread_id: "th-1", in_reply_to: "<m@x>", references: [] } });
    expect(reply.res.status).toBe(403);
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  describe("designed email from the COMPANY sender", () => {
    const fromCompany = (template: Row | undefined = tpl(), cfg: FakeDbCfg = { application: APP }) => send(template, cfg, { from_account_id: "company" });

    it("sends html + text from the verified company address with the server-resolved brand; the no-reply resolver is never asked", async () => {
      const { res } = await fromCompany();
      expect(res.status).toBe(200);
      const sent = resendSendMock.mock.calls[0][0];
      expect(sent.from).toBe("Admizz Education <hello@mail.admizz.com>");
      expect(sent.replyTo).toBe("hello@admizz.com"); // the tenant Reply-To (token path is covered below)
      expect(sent.html).toContain("#123456");
      expect(sent.html).toContain("https://cdn.example.com/company-logo.png");
      expect(sent.html).not.toContain("Putalisadak, Kathmandu"); // EDGEX-237
      expect(sent.html).not.toMatch(/<svg|data:|\{\{/);
      expect(typeof sent.text).toBe("string");
      expect(resolveNoReplyMock).not.toHaveBeenCalled();
    });

    it("never takes brand values from the client", async () => {
      await fromCompany(tpl({ brand: { color: "#FF0000", name: "Evil" }, color: "#FF0000" }));
      const html: string = resendSendMock.mock.calls[0][0].html;
      expect(html).not.toContain("#FF0000");
      expect(html).not.toContain("Evil");
    });

    it("keeps the company path's own behaviour: the reply-capture token becomes the Reply-To when inbound is on", async () => {
      process.env.EDGEX_INBOUND_ENABLED = "true";
      const { res, log } = await fromCompany(tpl(), { application: APP, tenantInboundEnabled: true });
      expect(res.status).toBe(200);
      expect(log.some((l) => l.table === "inbound_addresses" && l.op === "insert")).toBe(true);
      const sent = resendSendMock.mock.calls[0][0];
      expect(sent.replyTo).toMatch(/@edgex\.zunkireelabs\.com/);
      expect(sent.html).toContain("Congratulations");
    });

    it("suppression still applies", async () => {
      loadSuppressedMock.mockResolvedValue(new Set(["art@gmail.com"]));
      const { res } = await fromCompany();
      expect(res.status).toBe(422);
      expect(resendSendMock).not.toHaveBeenCalled();
    });
  });

  it("422 for an unknown design / ready email and for an unsafe button link", async () => {
    expect((await send(tpl({ design: "neon" }))).res.status).toBe(422);
    expect((await send(tpl({ email_id: "nope" }))).res.status).toBe(422);
    expect((await send(tpl({ cta_url: "javascript:alert(1)" }))).res.status).toBe(422);
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it("422 and nothing sent when a placeholder has no value for this lead (no 'an offer from .')", async () => {
    const { res, json } = await send(tpl(), { application: null });
    expect(res.status).toBe(422);
    expect(JSON.stringify(json)).toMatch(/university/);
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it("a token left only in the Subject is refused and the error names the Subject (and the other places)", async () => {
    const words = { email_id: "offer", heading: "You have an offer", body_html: "<p>Details soon.</p>", eyebrow: "", cta_label: "", cta_url: "" };
    const only = await send(tpl(words), { application: null }, { subject: "Offer from {{university}}" });
    expect(only.res.status).toBe(422);
    expect(JSON.stringify(only.json)).toContain("{{university}} is still in: Subject.");
    const more = await send(tpl({ ...words, heading: "From {{university}}" }), { application: null }, { subject: "Offer from {{university}}" });
    expect(JSON.stringify(more.json)).toContain("is still in: Subject, Heading.");
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it("fill-ins and a counsellor leftover are refused naming the place", async () => {
    const sub = await send(tpl(), { application: APP }, { subject: "Visa [[date]]" });
    expect(sub.res.status).toBe(422);
    expect(JSON.stringify(sub.json)).toContain("Fill in: date (in Subject).");
    const body = await send(tpl({ email_id: "offer", body_html: "<p>Accept by [[deadline]]</p>" }), { application: APP });
    expect(JSON.stringify(body.json)).toContain("Fill in: deadline (in Message).");
    const c = await send(tpl({ email_id: "welcome", heading: "Hello", body_html: "<p>{{counselor}} will help</p>", eyebrow: "", cta_label: "", cta_url: "" }), { application: APP });
    expect(c.res.status).toBe(422);
    expect(JSON.stringify(c.json)).toContain("Assign a counsellor to this lead first, or delete {{counselor}} from: Message.");
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it("422 and nothing sent while a [[fill-in]] marker is left in the words or the subject, naming it", async () => {
    const { res, json } = await send(tpl({ email_id: "offer", body_html: "<p>Accept by [[deadline]] at {{university}}</p>" }));
    expect(res.status).toBe(422);
    expect(JSON.stringify(json)).toContain("Fill in: deadline");
    expect(resendSendMock).not.toHaveBeenCalled();
    const second = await send(tpl(), { application: APP }, { subject: "Visa [[date]]" });
    expect(second.res.status).toBe(422);
    expect(JSON.stringify(second.json)).toContain("date");
  });

  it("the hidden preview line never blocks: a lead with no country, body placeholder replaced, still sends (200) with the fallback preview line and no {{", async () => {
    const { res } = await send(
      tpl({ email_id: "visa", heading: "Congratulations, {{first_name}}!", body_html: "<p>Your visa is approved.</p>", eyebrow: "", cta_label: "", cta_url: "" }),
      { application: { ...APP, country: null, countries: null } },
    );
    expect(res.status).toBe(200);
    const html: string = resendSendMock.mock.calls[0][0].html;
    expect(html).toContain("Your student visa has been granted. Here is what to do before you fly.");
    expect(html).not.toContain("{{");
  });

  it("without a template block the no-reply send is unchanged (branded layout, no text part)", async () => {
    await send(undefined);
    const sent = resendSendMock.mock.calls[0][0];
    expect(sent.html.startsWith("<!DOCTYPE html>")).toBe(true);
    expect(sent.text).toBeUndefined();
  });

  describe("course / intake backup from the lead's own fields", () => {
    const bodyWith = (extra: Row = {}) => tpl({ email_id: "offer", body_html: "<p>{{university}} {{course}} {{intake}}</p>", cta_label: "", cta_url: "", eyebrow: "", ...extra });
    it("no application: course and intake come from the lead's field_of_study and intake_term (university stays missing -> 422)", async () => {
      const { res, json } = await send(tpl({ email_id: "docs", body_html: "<p>{{course}} / {{intake}}</p>", cta_label: "", cta_url: "", eyebrow: "" }), { application: null, lead: { first_name: "Art", last_name: "Dutta", field_of_study: "Nursing", intake_term: "September 2027" } });
      expect(res.status).toBe(200);
      const sent = resendSendMock.mock.calls[0][0];
      expect(sent.html).toContain("Nursing / September 2027");
      void json;
    });
    it("application values win over the lead's own fields", async () => {
      const { res } = await send(bodyWith(), { application: APP, lead: { first_name: "Art", last_name: "Dutta", field_of_study: "Nursing", intake_term: "September 2027" } });
      expect(res.status).toBe(200);
      const html: string = resendSendMock.mock.calls[0][0].html;
      expect(html).toContain("University of Melbourne Master of IT February 2027");
      expect(html).not.toContain("Nursing");
    });
    it("university has no lead-level backup: still blocked without an application", async () => {
      const { res, json } = await send(bodyWith(), { application: null, lead: { first_name: "Art", last_name: "Dutta", field_of_study: "Nursing", intake_term: "September 2027" } });
      expect(res.status).toBe(422);
      expect(JSON.stringify(json)).toContain("university");
    });
  });

  describe("signature and {{counselor}}", () => {
    const welcome = (over: Row = {}) => tpl({
      email_id: "welcome", design: "clean", eyebrow: "Welcome", heading: "Welcome, {{first_name}}",
      body_html: "<p>{{counselor}} will be your counsellor.</p>", cta_label: "", cta_url: "", ...over,
    });
    beforeEach(() => { for (const k of Object.keys(userNames)) delete userNames[k]; });

    it("the signature is the logged-in sender: their name, then the company; never 'Counsellor'", async () => {
      userNames["user-1"] = "Manish Sharma";
      const { res } = await send(tpl(), { application: APP });
      expect(res.status).toBe(200);
      const sent = resendSendMock.mock.calls[0][0];
      expect(sent.html).toContain("Manish Sharma");
      expect(sent.html).toContain(">MS<");
      expect(sent.html).not.toContain("Counsellor");
      expect(sent.text).toContain("Manish Sharma, Admizz Education");
    });

    it("a sender without a display name signs 'The {company} team' with no badge", async () => {
      const { res } = await send(tpl(), { application: APP });
      expect(res.status).toBe(200);
      const sent = resendSendMock.mock.calls[0][0];
      expect(sent.html).toContain("The Admizz Education team");
      expect(sent.html).not.toContain('width="46" height="46"');
      expect(sent.text).toContain("The Admizz Education team");
    });

    it("Welcome with no assignee is 422 (never the sender or the company as counsellor) and nothing is sent", async () => {
      userNames["user-1"] = "Manish Sharma";
      const { res, json } = await send(welcome(), { application: APP });
      expect(res.status).toBe(422);
      expect(JSON.stringify(json)).toContain("Assign a counsellor to this lead first");
      expect(resendSendMock).not.toHaveBeenCalled();
    });

    it("Welcome with an assignee: the assignee is in the body, the sender in the signature", async () => {
      userNames["user-1"] = "Manish Sharma";
      userNames["assignee-1"] = "Rohan Karki";
      const { res } = await send(welcome(), { application: APP, lead: { first_name: "Art", last_name: "Dutta", assigned_to: "assignee-1" } });
      expect(res.status).toBe(200);
      const html: string = resendSendMock.mock.calls[0][0].html;
      expect(html).toContain("Rohan Karki will be your counsellor.");
      expect(html).toContain("Manish Sharma");
    });
  });
});

describe("EDGEX-214: the owner signs as another team member (company / no-reply sender, name only)", () => {
  const OWNER = { ...AUTH, role: "owner" } as unknown as AuthContext;
  const SITA = "11111111-aaaa-4aaa-8aaa-111111111111";
  const STRANGER = "22222222-aaaa-4aaa-8aaa-222222222222";
  const tplBody = { email_id: "visa", design: "celebrate", eyebrow: "Visa approved", heading: "Congratulations", body_html: "<p>Done.</p>", cta_label: "", cta_url: "" };
  const REPLY = { thread_id: "t-1", in_reply_to: "<abc@lead.mail>", references: ["<x@y>"] };
  const THREAD = { replyThread: { id: "t-1", message_count: 2, lead_id: "lead-1", contact_id: null, connected_email_account_id: null }, priorCompanyEmail: true };
  const designed = (over: Row = {}, auth: AuthContext = OWNER) => run({ from_account_id: "no-reply", template: tplBody, subject: "Hi", body_html: "<p>x</p>", ...over }, { application: { university_name: "U", program_name: "P", country: "AU", countries: null, intake_term: "Feb" } }, auth);
  const branded = (over: Row = {}, auth: AuthContext = OWNER) => run({ reply_context: REPLY, subject: "Re: Hello", reply_style: "branded", ...over }, THREAD, auth);

  beforeEach(() => {
    process.env.NEXT_PUBLIC_APP_URL = "https://app.example.com";
    userNames["user-1"] = "Manish Sharma"; userNames[SITA] = "Sita Rai"; userNames[STRANGER] = "Other Tenant Person";
  });
  afterEach(() => { for (const k of Object.keys(userNames)) delete userNames[k]; });

  it("owner + another member: that name in the designed email and in the branded reply; stored sender stays the real user", async () => {
    const r1 = await designed({ sign_as_user_id: SITA });
    expect(r1.res.status).toBe(200);
    const d = resendSendMock.mock.calls[0][0];
    expect(d.html).toContain("Sita Rai");
    expect(d.html).not.toContain("Manish Sharma");
    expect(d.text).toContain("Sita Rai");
    expect(r1.log.find((l) => l.table === "emails" && l.op === "insert")!.payload!.sender_user_id).toBe("user-1");
    resendSendMock.mockClear();
    const r2 = await branded({ sign_as_user_id: SITA });
    expect(r2.res.status).toBe(200);
    expect(resendSendMock.mock.calls[0][0].html).toContain("Sita Rai");
  });

  it("owner + self (or nothing): their own name", async () => {
    for (const over of [{ sign_as_user_id: "user-1" }, {}]) {
      resendSendMock.mockClear();
      expect((await designed(over)).res.status).toBe(200);
      expect(resendSendMock.mock.calls[0][0].html).toContain("Manish Sharma");
    }
  });

  it("a counselor or admin who sends sign_as_user_id gets 403, nothing sent", async () => {
    for (const role of ["counselor", "admin"]) {
      const who = { ...AUTH, role } as unknown as AuthContext;
      expect((await designed({ sign_as_user_id: SITA }, who)).res.status).toBe(403);
      expect((await branded({ sign_as_user_id: SITA }, who)).res.status).toBe(403);
    }
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it("owner + a person from another tenant, an unknown id, or text that is not an id: 400, nothing sent", async () => {
    for (const id of [STRANGER, "99999999-aaaa-4aaa-8aaa-999999999999", "Boss Person"]) {
      expect((await designed({ sign_as_user_id: id })).res.status).toBe(400);
    }
    expect(resendSendMock).not.toHaveBeenCalled();
  });
});
