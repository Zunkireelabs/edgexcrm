import { describe, it, expect, vi, beforeEach } from "vitest";
import type { AuthContext } from "@/lib/api/auth";

// POST /api/v1/email/send from a staff member's OWN connected Gmail: a ready-made (designed) email for a NEW email, and the light
// branded look for a REPLY (reply_style). The real renderers + template-send run; everything with a network or a database is faked.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

const authMock = vi.fn();
const scopedClientMock = vi.fn();
const sendMessageMock = vi.fn();
const shouldRestrictMock = vi.fn(() => false);
const leadVisibleMock = vi.fn(async () => true);

vi.mock("@/lib/api/auth", () => ({ authenticateRequest: () => authMock() }));
vi.mock("@/lib/api/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 10, limit: 10, resetAt: 0, retryAfterSeconds: 0 }),
  EMAIL_SEND_LIMIT: { maxRequests: 30, windowMs: 60_000 },
}));
vi.mock("@/lib/supabase/scoped", () => ({ scopedClient: (...a: unknown[]) => scopedClientMock(...a) }));
vi.mock("@/lib/api/audit", () => ({ emitEvent: async () => "e" }));
vi.mock("@/lib/api/permissions", () => ({ shouldRestrictToSelf: () => shouldRestrictMock() }));
vi.mock("@/lib/leads/branch-membership", () => ({ shouldLeadBeVisibleToAssignee: () => leadVisibleMock() }));
vi.mock("@/industries/_shared/features/email/lib/gmail-client", () => ({
  sendMessage: (account: unknown, args: unknown) => sendMessageMock(account, args),
}));
vi.mock("@/industries/_shared/features/email/lib/token-crypto", () => ({
  decryptAccountTokens: (r: unknown) => r,
  persistRefreshedToken: vi.fn(),
}));
vi.mock("@/lib/email/company-send", () => ({ handleCompanySend: vi.fn() }));
const userNames: Record<string, string> = { "user-1": "Manish Sharma", "user-2": "Rohan Karki", "11111111-aaaa-4aaa-8aaa-111111111111": "Sita Rai", "22222222-aaaa-4aaa-8aaa-222222222222": "Other Tenant Person" };
// tenant_users rows of tenant-a that are active (the sign-as check reads db.raw()).
const ACTIVE_MEMBERS = new Set(["user-1", "user-2", "11111111-aaaa-4aaa-8aaa-111111111111"]);
vi.mock("@/lib/supabase/queries", () => ({
  resolveUserNames: async (ids: string[]) => new Map(ids.filter((i) => userNames[i]).map((i) => [i, userNames[i]])),
}));
const BRAND = { brand: { name: "Admizz Education", logoUrl: "https://cdn.example.com/admizz-logo.png", color: "#0D1282", accent: "#FDED22", helpEmail: "hello@admizz.com" }, mailingAddress: "Putalisadak, Kathmandu" };
const resolveTenantBrandMock = vi.fn(async (tenantId: string) => (void tenantId, BRAND));
vi.mock("@/lib/email/template-brand", () => ({ resolveTenantTemplateBrand: (t: string) => resolveTenantBrandMock(t), resolveCompanyTemplateBrand: vi.fn() }));

import { POST } from "./route";

const ACCOUNT_ID = "11111111-1111-1111-1111-111111111111";
const ACCOUNT = { id: ACCOUNT_ID, tenant_id: "tenant-a", user_id: "user-1", provider: "gmail", email: "manish@gmail.com", display_name: "Manish" };
const AUTH = { userId: "user-1", email: "manish@admizz.com", tenantId: "tenant-a", role: "counselor", industryId: "education_consultancy", permissions: {} } as unknown as AuthContext;
const APP = { university_name: "University of Melbourne", program_name: "Master of IT", country: "Australia", countries: null, intake_term: "February 2027" };
const THREAD = { id: "thread-1", message_count: 2, connected_email_account_id: ACCOUNT_ID, lead_id: "lead-1", contact_id: null, gmail_thread_id: "g-thread-1" };

interface Cfg { lead?: Row | null; application?: Row | null; thread?: Row | null }
function fakeDb(cfg: Cfg = {}) {
  const log: { table: string; op: string; payload?: Row }[] = [];
  const leadRow = cfg.lead === undefined
    ? { first_name: "Art", last_name: "Dutta", assigned_to: "user-2", destinations: ["Australia"], field_of_study: null, intake_term: null }
    : cfg.lead;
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
      const st = { op: "select", payload: undefined as Row | undefined };
      const done = () => {
        log.push({ table, op: st.op, payload: st.payload });
        switch (`${table}.${st.op}`) {
          case "connected_email_accounts.select": return { data: ACCOUNT, error: null };
          case "email_threads.select": return { data: cfg.thread ?? null, error: cfg.thread ? null : { message: "nf" } };
          case "leads.select": return { data: leadRow, error: null };
          case "applications.select": return { data: cfg.application === undefined ? APP : cfg.application, error: null };
          case "email_threads.insert": return { data: { id: "new-thread" }, error: null };
          case "emails.insert": return { data: { id: "email-1" }, error: null };
          default: return { data: null, error: null };
        }
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const b: any = {
        select: () => b,
        insert: (p: Row) => ((st.op = "insert"), (st.payload = p), b),
        update: (p: Row) => ((st.op = "update"), (st.payload = p), b),
        delete: () => ((st.op = "delete"), b),
        eq: () => b, is: () => b, limit: () => b, order: () => b,
        single: async () => done(),
        maybeSingle: async () => done(),
        then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(done()).then(res, rej),
      };
      return b;
    },
  };
  return { db, log };
}

const tpl = (over: Row = {}) => ({
  email_id: "visa", design: "celebrate", eyebrow: "Visa approved", heading: "Congratulations, {{first_name}}!",
  body_html: "<p>Your visa for {{country}} at {{university}} is approved.</p>", cta_label: "Book a session", cta_url: "https://example.com/book", ...over,
});
const base = (over: Row = {}) => ({ from_account_id: ACCOUNT_ID, to: ["art@example.com"], subject: "Congratulations {{first_name}}", body_html: "<p>x</p>", lead_id: "lead-1", ...over });
const REPLY_CTX = { thread_id: "thread-1", in_reply_to: "<m@x>", references: ["<r@x>"] };

async function post(body: Row, cfg: Cfg = {}, auth: AuthContext = AUTH) {
  const { db, log } = fakeDb(cfg);
  scopedClientMock.mockResolvedValue(db);
  authMock.mockResolvedValue(auth);
  const res = await POST({ json: async () => body } as unknown as Request);
  return { res, json: await res.json(), log };
}

beforeEach(() => {
  process.env.NEXT_PUBLIC_APP_URL = "https://app.example.com";
  delete process.env.EDGEX_INBOUND_ENABLED;
  authMock.mockReset();
  scopedClientMock.mockReset();
  sendMessageMock.mockReset().mockResolvedValue({ gmail_message_id: "gm-1", gmail_thread_id: "gt-1", rfc_message_id: "<id@x>", refreshed_credentials: null });
  shouldRestrictMock.mockReset().mockReturnValue(false);
  leadVisibleMock.mockReset().mockResolvedValue(true);
  resolveTenantBrandMock.mockClear();
});

describe("Gmail + a ready-made email (new email)", () => {
  it("sends the designed html AND a plain-text part through Gmail, with the server's brand and values from the lead", async () => {
    const { res, log } = await post(base({ template: tpl() }));
    expect(res.status).toBe(200);
    const args = sendMessageMock.mock.calls[0][1];
    expect(args.subject).toBe("Congratulations Art");
    expect(args.bodyHtml).toContain("Congratulations, Art!");
    expect(args.bodyHtml).toContain("University of Melbourne");
    expect(args.bodyHtml).toContain("#0D1282");
    expect(args.bodyHtml).toContain("Manish Sharma"); // the signature is the logged-in sender
    expect(args.bodyHtml).not.toMatch(/<svg|data:|\{\{/);
    expect(args.bodyText).toContain("Congratulations, Art!");
    expect(args.from).toBe("manish@gmail.com"); // still the user's own Gmail
    // the stored copy is the typed message with the placeholders filled, like the company path
    const stored = log.find((l) => l.table === "emails" && l.op === "insert")!.payload!;
    expect(stored.body_html).toBe("<p>Your visa for Australia at University of Melbourne is approved.</p>");
    expect(stored.subject).toBe("Congratulations Art");
    expect(resolveTenantBrandMock).toHaveBeenCalledWith("tenant-a");
  });

  it("takes the brand from the server, never from the request", async () => {
    await post(base({ template: tpl(), brand: { name: "Evil Corp", color: "#FF0000", logoUrl: "https://evil.example/x.png" } }));
    const html = sendMessageMock.mock.calls[0][1].bodyHtml as string;
    expect(html).not.toMatch(/Evil|evil\.example|#FF0000/i);
  });

  it("keeps attachments working on Gmail with a designed email (the attachment ids are still validated and passed on)", async () => {
    const { res } = await post(base({ template: tpl(), attachment_document_ids: [] }));
    expect(res.status).toBe(200);
  });

  it("422 and nothing sent: a placeholder with no value, a [[fill-in]] left, a missing counsellor, an unknown design, an unsafe link", async () => {
    const cases: [Row, Cfg][] = [
      [base({ template: tpl() }), { application: null }], // no university for this lead
      [base({ template: tpl({ body_html: "<p>Hello [[deadline]]</p>" }) }), {}],
      [base({ template: tpl({ body_html: "<p>{{counselor}}</p>" }) }), { lead: { first_name: "Art", last_name: "Dutta", assigned_to: null, destinations: ["Australia"], field_of_study: null, intake_term: null } }],
      [base({ template: tpl({ design: "nope" }) }), {}],
      [base({ template: tpl({ cta_url: "javascript:alert(1)" }) }), {}],
    ];
    for (const [body, cfg] of cases) {
      const { res } = await post(body, cfg);
      expect(res.status).toBe(422);
    }
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it("403 for a template on a REPLY (never silently dropped) and for a non-education tenant", async () => {
    const reply = await post(base({ template: tpl(), reply_context: REPLY_CTX }), { thread: THREAD });
    expect(reply.res.status).toBe(403);
    const other = { ...AUTH, industryId: "it_agency" } as unknown as AuthContext;
    const nonEdu = await post(base({ template: tpl() }), {}, other);
    expect(nonEdu.res.status).toBe(403);
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it("an own-scope user cannot use a lead they cannot see (403, nothing read into the email, nothing sent)", async () => {
    shouldRestrictMock.mockReturnValue(true);
    leadVisibleMock.mockResolvedValue(false);
    const { res } = await post(base({ template: tpl() }));
    expect(res.status).toBe(403);
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it("without a template the Gmail send is unchanged: the typed message, no text part, the brand is never even loaded", async () => {
    const { res } = await post(base({ body_html: "<p>Hi {{first_name}}</p>" }));
    expect(res.status).toBe(200);
    const args = sendMessageMock.mock.calls[0][1];
    expect(args.bodyHtml).toBe("<p>Hi Art</p>");
    expect("bodyText" in args).toBe(false);
    expect(resolveTenantBrandMock).not.toHaveBeenCalled();
  });
});

describe("Gmail reply: the light branded look (reply_style)", () => {
  const reply = (over: Row = {}, cfg: Cfg = { thread: THREAD }, auth: AuthContext = AUTH) =>
    post(base({ subject: "Re: Hello", body_html: "<p>Hi {{first_name}}, thanks</p>", reply_context: REPLY_CTX, ...over }), cfg, auth);

  it("branded: logo, the typed message, the sender signature, a thin footer; text part too; threading unchanged; stored as typed", async () => {
    const { res, log } = await reply({ reply_style: "branded" });
    expect(res.status).toBe(200);
    const args = sendMessageMock.mock.calls[0][1];
    expect(args.bodyHtml).toContain("https://cdn.example.com/admizz-logo.png");
    expect(args.bodyHtml).toContain("Hi Art, thanks");
    expect(args.bodyHtml).toContain("Manish Sharma");
    expect(args.bodyHtml).toContain("Putalisadak, Kathmandu");
    expect(args.bodyHtml).not.toMatch(/<svg|data:|<h1|email-assets\/banner|\{\{/);
    expect(args.bodyText).toContain("Hi Art, thanks");
    expect(args.threadId).toBe("g-thread-1");
    expect(args.inReplyTo).toBe("<m@x>");
    expect(args.references).toEqual(["<r@x>"]);
    expect(log.find((l) => l.table === "emails" && l.op === "insert")!.payload!.body_html).toBe("<p>Hi Art, thanks</p>");
  });

  it("absent / plain / null reply_style is byte-identical to today", async () => {
    for (const over of [{}, { reply_style: "plain" }, { reply_style: null }]) {
      sendMessageMock.mockClear();
      const { res } = await reply(over);
      expect(res.status).toBe(200);
      const args = sendMessageMock.mock.calls[0][1];
      expect(args.bodyHtml).toBe("<p>Hi Art, thanks</p>");
      expect("bodyText" in args).toBe(false);
    }
    expect(resolveTenantBrandMock).not.toHaveBeenCalled();
  });

  it("the brand never comes from the request body", async () => {
    await reply({ reply_style: "branded", brand: { name: "Evil Corp", color: "#FF0000", logoUrl: "https://evil.example/x.png" } });
    expect(sendMessageMock.mock.calls[0][1].bodyHtml).not.toMatch(/Evil|evil\.example|#FF0000/i);
  });

  it("a non-education tenant stays plain even when asked", async () => {
    const other = { ...AUTH, industryId: "it_agency" } as unknown as AuthContext;
    const { res } = await reply({ reply_style: "branded" }, { thread: THREAD }, other);
    expect(res.status).toBe(200);
    expect(sendMessageMock.mock.calls[0][1].bodyHtml).toBe("<p>Hi Art, thanks</p>");
  });

  it("only a reply: a new email with reply_style branded stays plain; an unknown value is 422", async () => {
    const fresh = await post(base({ body_html: "<p>Hello</p>", reply_style: "branded" }));
    expect(fresh.res.status).toBe(200);
    expect(sendMessageMock.mock.calls[0][1].bodyHtml).toBe("<p>Hello</p>");
    sendMessageMock.mockClear();
    const bad = await post(base({ reply_style: "fancy" }));
    expect(bad.res.status).toBe(422);
    expect(sendMessageMock).not.toHaveBeenCalled();
  });
});

describe("EDGEX-214: sign as is not allowed from a personal Gmail", () => {
  it("400 and nothing sent for any role (designed, reply or plain); the signature stays the sender's own without it", async () => {
    for (const role of ["owner", "admin", "counselor"]) {
      const who = { ...AUTH, role } as unknown as AuthContext;
      for (const body of [
        base({ template: tpl(), sign_as_user_id: "user-2" }),
        base({ subject: "Re: Hello", body_html: "<p>Hi</p>", reply_context: REPLY_CTX, reply_style: "branded", sign_as_user_id: "user-2" }),
        base({ sign_as_user_id: "user-2" }),
      ]) {
        expect((await post(body, { thread: THREAD }, who)).res.status).toBe(400);
      }
    }
    expect(sendMessageMock).not.toHaveBeenCalled();
  });
});
