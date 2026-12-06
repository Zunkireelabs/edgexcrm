// EDGEX-202: files picked from the computer arrive as multipart/form-data (a "payload" JSON field + "files"). Real Request objects.
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { AuthContext } from "@/lib/api/auth";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

const authenticateRequestMock = vi.fn();
const scopedClientMock = vi.fn();
const sendMessageMock = vi.fn();
const handleCompanySendMock = vi.fn();
const storageWriteMock = vi.fn();

vi.mock("@/lib/api/auth", () => ({ authenticateRequest: authenticateRequestMock }));
vi.mock("@/industries/_loader", () => ({ getFeatureAccess: () => true }));
vi.mock("@/lib/api/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 10, limit: 10, resetAt: 0, retryAfterSeconds: 0 }),
  EMAIL_SEND_LIMIT: { maxRequests: 30, windowMs: 60_000 },
}));
vi.mock("@/lib/supabase/scoped", () => ({ scopedClient: scopedClientMock }));
vi.mock("@/industries/_shared/features/email/lib/gmail-client", () => ({ sendMessage: (a: unknown, b: unknown) => sendMessageMock(a, b) }));
vi.mock("@/industries/_shared/features/email/lib/token-crypto", () => ({ decryptAccountTokens: (r: Row) => r, persistRefreshedToken: async () => {} }));
vi.mock("@/lib/api/audit", () => ({ emitEvent: async () => "e1" }));
vi.mock("@/lib/documents/access", () => ({ assertDocumentVisible: async () => null }));
vi.mock("@/lib/documents/storage/r2-provider", () => ({
  getDocumentStorageProvider: () => ({ getBytes: async () => new Uint8Array(), putObject: (...a: unknown[]) => storageWriteMock(...a), upload: (...a: unknown[]) => storageWriteMock(...a) }),
}));
vi.mock("@/lib/email/company-send", () => ({ handleCompanySend: (...a: unknown[]) => handleCompanySendMock(...a) }));

const AUTH = { userId: "user-1", email: "m@admizz.org", tenantId: "t1", role: "counselor", industryId: "education_consultancy", permissions: {} } as unknown as AuthContext;
const ACCOUNT = { id: "11111111-1111-1111-1111-111111111111", user_id: "user-1", provider: "gmail", email: "m@admizz.org", display_name: "M", refresh_token: "r" };
const LEAD = "22222222-2222-2222-2222-222222222222";
const base = { from_account_id: ACCOUNT.id, subject: "Hi", body_html: "<p>Hi</p>", to: ["s@example.com"], lead_id: LEAD };

let log: { table: string; op: string; payload?: Row }[];

function fakeDb() {
  return {
    raw: () => ({}),
    from(table: string) {
      const st = { op: "select", payload: undefined as Row | undefined };
      const done = () => {
        log.push({ table, op: st.op, payload: st.payload });
        if (table === "connected_email_accounts") return { data: ACCOUNT, error: null };
        if (table === "leads") return { data: { first_name: "Asha", last_name: "K" } };
        return { data: { id: `${table}-1` }, error: null };
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const b: any = {
        select: () => b, eq: () => b,
        insert: (p: Row) => ((st.op = "insert"), (st.payload = p), b),
        update: (p: Row) => ((st.op = "update"), (st.payload = p), b),
        delete: () => ((st.op = "delete"), b),
        single: async () => done(), maybeSingle: async () => done(),
        then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(done()).then(res, rej),
      };
      return b;
    },
  };
}

const file = (name: string, type: string, size = 20) => new File([new Uint8Array(size).fill(3)], name, { type });
function multipartRequest(payload: Row, files: File[], headers: Record<string, string> = {}) {
  const form = new FormData();
  form.append("payload", JSON.stringify(payload));
  for (const f of files) form.append("files", f, f.name);
  return new Request("http://x/api/v1/email/send", { method: "POST", body: form, headers });
}
async function post(req: Request) {
  const { POST } = await import("./route");
  const res = await POST(req);
  return { res, json: await res.json() };
}

beforeEach(() => {
  delete process.env.EDGEX_INBOUND_ENABLED;
  log = [];
  authenticateRequestMock.mockReset().mockResolvedValue(AUTH);
  scopedClientMock.mockReset().mockImplementation(async () => fakeDb());
  sendMessageMock.mockReset().mockResolvedValue({ gmail_message_id: "g1", gmail_thread_id: "gt1", rfc_message_id: "<m@x>", refreshed_credentials: null });
  handleCompanySendMock.mockReset().mockResolvedValue(new Response(JSON.stringify({ data: { ok: true } }), { status: 200 }));
  storageWriteMock.mockReset();
});

describe("POST /api/v1/email/send — multipart (files from the computer)", () => {
  it("company sender: the route reads the payload + files and hands both to the company path", async () => {
    const { res } = await post(multipartRequest({ ...base, from_account_id: "company" }, [file("a.pdf", "application/pdf"), file("b.png", "image/png")]));
    expect(res.status).toBe(200);
    expect(handleCompanySendMock).toHaveBeenCalledTimes(1);
    const [auth, body, files] = handleCompanySendMock.mock.calls[0] as [AuthContext, Row, File[]];
    expect(auth).toBe(AUTH);
    expect(body).toMatchObject({ from_account_id: "company", subject: "Hi", lead_id: LEAD });
    expect(files.map((f) => f.name)).toEqual(["a.pdf", "b.png"]);
  });

  it("the no-reply sender is handed the same way", async () => {
    await post(multipartRequest({ ...base, from_account_id: "no-reply" }, [file("a.pdf", "application/pdf")]));
    expect((handleCompanySendMock.mock.calls[0][2] as File[]).map((f) => f.name)).toEqual(["a.pdf"]);
  });

  it("the plain JSON request still works and carries no files (regression)", async () => {
    const req = new Request("http://x", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...base, from_account_id: "company" }) });
    const { res } = await post(req);
    expect(res.status).toBe(200);
    expect(handleCompanySendMock.mock.calls[0][2]).toEqual([]);
  });

  it("Gmail path (secondary): a computer file goes with the email, is recorded by name only, and is never stored", async () => {
    const { res } = await post(multipartRequest(base, [file("scan.pdf", "application/pdf", 30)]));
    expect(res.status).toBe(200);
    const args = sendMessageMock.mock.calls[0][1] as Row;
    expect(args.attachments).toHaveLength(1);
    expect(args.attachments[0]).toMatchObject({ filename: "scan.pdf", contentType: "application/pdf" });
    expect(args.attachments[0].content.byteLength).toBe(30);
    const email = log.find((c) => c.table === "emails" && c.op === "insert")!.payload!;
    expect(email.attachments).toEqual([{ filename: "scan.pdf", size: 30, content_type: "application/pdf", source: "computer" }]);
    expect(storageWriteMock).not.toHaveBeenCalled();
    expect(log.some((c) => c.table.startsWith("applicant_document") && c.op !== "select")).toBe(false);
  });

  it("Gmail path: a blocked type or a wrong MIME sends nothing", async () => {
    for (const bad of [file("setup.exe", "application/x-msdownload"), file("fake.pdf", "text/html")]) {
      const { res, json } = await post(multipartRequest(base, [bad]));
      expect(res.status).toBe(400);
      expect(json.error.code).toBe("ATTACHMENT_TYPE_NOT_ALLOWED");
    }
    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(log.some((c) => c.table === "emails" && c.op === "insert")).toBe(false);
  });

  it("Gmail path: no files and no ids behaves as before (no attachments key, none stored)", async () => {
    const { res } = await post(multipartRequest(base, []));
    expect(res.status).toBe(200);
    expect("attachments" in (sendMessageMock.mock.calls[0][1] as Row)).toBe(false);
    expect("attachments" in log.find((c) => c.table === "emails" && c.op === "insert")!.payload!).toBe(false);
  });

  it("an upload declared larger than 15 MB + overhead is refused with 413 before anything runs", async () => {
    const { res, json } = await post(multipartRequest(base, [], { "content-length": String(20 * 1024 * 1024) }));
    expect(res.status).toBe(413);
    expect(json.error.code).toBe("ATTACHMENTS_TOO_LARGE");
    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(handleCompanySendMock).not.toHaveBeenCalled();
  });

  it("a multipart request without a valid payload is a 422", async () => {
    const form = new FormData();
    form.append("files", file("a.pdf", "application/pdf"), "a.pdf");
    const { res } = await post(new Request("http://x", { method: "POST", body: form }));
    expect(res.status).toBe(422);
  });
});
