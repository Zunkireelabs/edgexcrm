import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { AuthContext } from "@/lib/api/auth";

// EDGEX-202: attachments on emails sent from the company addresses (hello@ and no-reply@). EdgeX documents go through the SAME
// resolveDocumentAttachments as the Gmail path; computer files arrive as File objects and are only ever held in memory.
// Everything around is faked in memory: no database, no network, no storage.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

const resolveSenderMock = vi.fn();
const resolveNoReplyMock = vi.fn();
const scopedClientMock = vi.fn();
const resendSendMock = vi.fn();
const assertDocumentVisibleMock = vi.fn();
const getBytesMock = vi.fn();
const storageWriteMock = vi.fn();   // any write-ish storage call: must stay at zero
const shouldRestrictMock = vi.fn(() => false);
const leadVisibleMock = vi.fn(async () => true);
const getFeatureAccessMock = vi.fn((...a: unknown[]) => { void a; return true; });

vi.mock("./sender", () => ({ resolveVerifiedCompanySender: (...a: unknown[]) => resolveSenderMock(...a) }));
vi.mock("./no-reply-sender", () => ({ resolveNoReplySender: (...a: unknown[]) => resolveNoReplyMock(...a) }));
vi.mock("@/lib/supabase/scoped", () => ({ scopedClient: (...a: unknown[]) => scopedClientMock(...a) }));
vi.mock("@/lib/api/permissions", () => ({ shouldRestrictToSelf: () => shouldRestrictMock() }));
vi.mock("@/lib/leads/branch-membership", () => ({ shouldLeadBeVisibleToAssignee: () => leadVisibleMock() }));
vi.mock("@/lib/api/audit", () => ({ emitEvent: async () => "evt-1" }));
vi.mock("./index", () => ({ getResendClient: () => ({ emails: { send: (p: unknown) => resendSendMock(p) } }) }));
vi.mock("@/lib/supabase/queries", () => ({ resolveUserNames: async () => new Map() }));
vi.mock("./template-brand", () => ({ resolveCompanyTemplateBrand: async () => ({ brand: { name: "Admizz" }, mailingAddress: null }) }));
vi.mock("./outbound/rate-limit", () => ({ acquireResendRateLimitSlot: async () => {} }));
vi.mock("./outbound/suppression", () => ({ normalizeEmail: (e: string) => e.trim().toLowerCase(), loadSuppressedEmails: async () => new Set() }));
vi.mock("@/industries/_loader", () => ({ getFeatureAccess: (...a: unknown[]) => getFeatureAccessMock(...a) }));
vi.mock("@/lib/documents/access", () => ({ assertDocumentVisible: (...a: unknown[]) => assertDocumentVisibleMock(...a) }));
vi.mock("@/lib/documents/storage/r2-provider", () => ({
  getDocumentStorageProvider: () => ({
    getBytes: (k: string) => getBytesMock(k),
    putObject: (...a: unknown[]) => storageWriteMock("putObject", ...a),
    upload: (...a: unknown[]) => storageWriteMock("upload", ...a),
    createUploadUrl: (...a: unknown[]) => storageWriteMock("createUploadUrl", ...a),
  }),
}));

const MB = 1024 * 1024;
const LEAD = "22222222-2222-2222-2222-222222222222";
const D1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const D2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";
const OTHER_LEAD_DOC = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3";
const AUTH = { userId: "user-1", email: "m@admizz.com", tenantId: "tenant-a", role: "counselor", industryId: "education_consultancy", permissions: {} } as unknown as AuthContext;
const HELLO = { from: "Admizz Education <hello@mail.admizz.com>", address: "hello@mail.admizz.com", name: "Admizz Education", replyTo: "hello@admizz.com" };
const NO_REPLY = {
  sender: { from: "Admizz Education <no-reply@mail.admizz.com>", address: "no-reply@mail.admizz.com", name: "Admizz Education", replyTo: "hello@admizz.com" },
  brand: { name: "Admizz Education", logoUrl: null, color: "#0D1282", accent: "#FDED22", helpEmail: "hello@admizz.com" },
};

let log: { table: string; op: string; payload?: Row }[];
let versions: Record<string, Row>;
let replyThread: Row | null;

function fakeDb() {
  let seq = 0;
  return {
    raw: () => ({}),
    from(table: string) {
      const st = { op: "select", payload: undefined as Row | undefined, id: undefined as unknown };
      const done = () => {
        log.push({ table, op: st.op, payload: st.payload });
        switch (`${table}.${st.op}`) {
          case "leads.select": return { data: { first_name: "Art", last_name: "Dutta" }, error: null };
          case "applicant_document_versions.select": return { data: versions[String(st.id)] ?? null, error: null };
          case "email_threads.select": return { data: replyThread, error: null };
          case "emails.select": return { data: { id: "prior" }, error: null };
          case "tenant_email_settings.select": return { data: { inbound_enabled: true }, error: null };
          case "email_threads.insert": return { data: { id: `thread-${++seq}` }, error: null };
          case "inbound_addresses.insert": return { data: { id: `addr-${++seq}` }, error: null };
          case "emails.insert": return { data: { id: `email-${++seq}` }, error: null };
          default: return { data: null, error: null };
        }
      };
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const b: any = {
        select: () => b,
        insert: (p: Row) => ((st.op = "insert"), (st.payload = p), b),
        update: (p: Row) => ((st.op = "update"), (st.payload = p), b),
        delete: () => ((st.op = "delete"), b),
        eq: (c: string, v: unknown) => (c === "id" && (st.id = v), b),
        is: () => b, limit: () => b, order: () => b,
        single: async () => done(),
        maybeSingle: async () => done(),
        then: (res: (v: unknown) => unknown, rej: (e: unknown) => unknown) => Promise.resolve(done()).then(res, rej),
      };
      return b;
    },
  };
}

const doc = (id: string, over: Row = {}) => ({
  document: { id, lead_id: LEAD, name: `n-${id}`, original_filename: `offer-${id.slice(-1)}.pdf`, mime_type: "application/pdf", file_size: 1000, current_version_id: `v-${id}`, ...over },
  lead: { id: LEAD },
});
const file = (name: string, type: string, size = 100) => new File([new Uint8Array(size).fill(5)], name, { type });

const ENV = ["EMAIL_TRANSPORT", "EMAIL_OUTBOUND_SANDBOX", "EDGEX_INBOUND_ENABLED", "INBOUND_TOKEN_SECRET", "INBOUND_EMAIL_DOMAINS", "INBOUND_ENV_MARKER"] as const;
const SAVED: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV) SAVED[k] = process.env[k];
  process.env.EMAIL_TRANSPORT = "resend";
  process.env.EMAIL_OUTBOUND_SANDBOX = "false";
  process.env.EDGEX_INBOUND_ENABLED = "true";   // inbound ON: a bad attachment must leave NO provisional thread / token behind
  process.env.INBOUND_TOKEN_SECRET = "test-secret";
  process.env.INBOUND_EMAIL_DOMAINS = "edgex.zunkireelabs.com";
  process.env.INBOUND_ENV_MARKER = "s";
  log = [];
  replyThread = null;
  versions = {
    [`v-${D1}`]: { id: `v-${D1}`, document_id: D1, storage_key: "key/d1", file_size: 1000, mime_type: "application/pdf" },
    [`v-${D2}`]: { id: `v-${D2}`, document_id: D2, storage_key: "key/d2", file_size: 2000, mime_type: "image/png" },
  };
  resolveSenderMock.mockReset().mockResolvedValue(HELLO);
  resolveNoReplyMock.mockReset().mockResolvedValue(NO_REPLY);
  scopedClientMock.mockReset().mockImplementation(async () => fakeDb());
  resendSendMock.mockReset().mockResolvedValue({ data: { id: "resend-1" }, error: null });
  shouldRestrictMock.mockReset().mockReturnValue(false);
  leadVisibleMock.mockReset().mockResolvedValue(true);
  getFeatureAccessMock.mockReset().mockReturnValue(true);
  storageWriteMock.mockReset();
  assertDocumentVisibleMock.mockReset().mockImplementation(async (_db: unknown, _auth: unknown, id: string) =>
    id === D1 || id === D2 ? doc(id, id === D2 ? { original_filename: "photo.png", mime_type: "image/png" } : {}) : id === OTHER_LEAD_DOC ? doc(id, { lead_id: "99999999-9999-4999-8999-999999999999" }) : null);
  getBytesMock.mockReset().mockImplementation(async (k: string) => new Uint8Array(k === "key/d1" ? [1, 2, 3] : [9, 9]));
});
afterEach(() => { for (const k of ENV) { if (SAVED[k] === undefined) delete process.env[k]; else process.env[k] = SAVED[k]; } });

async function send(body: Row, files: File[] = []) {
  const { handleCompanySend } = await import("./company-send");
  const res = await handleCompanySend(AUTH, { from_account_id: "company", to: ["art@gmail.com"], subject: "Offer", body_html: "<p>Hi</p>", lead_id: LEAD, ...body }, files);
  return { res, json: await res.json() };
}
const wrote = (table: string) => log.some((c) => c.table === table && c.op !== "select");
const nothingLeftBehind = () => {
  expect(resendSendMock).not.toHaveBeenCalled();
  expect(log.some((c) => c.table === "email_threads" && c.op === "insert")).toBe(false);   // no provisional thread
  expect(log.some((c) => c.table === "inbound_addresses")).toBe(false);                    // no reply token
  expect(log.some((c) => c.table === "emails" && c.op === "insert")).toBe(false);
};

describe("company sender (hello@) with attachments", () => {
  it("EdgeX documents only: Resend gets filename, bytes and type", async () => {
    const { res } = await send({ attachment_document_ids: [D1, D2] });
    expect(res.status).toBe(200);
    const sent = resendSendMock.mock.calls[0][0];
    expect(sent.from).toBe(HELLO.from);
    expect(sent.attachments).toHaveLength(2);
    expect(sent.attachments[0]).toMatchObject({ filename: "offer-1.pdf", contentType: "application/pdf" });
    expect([...sent.attachments[0].content]).toEqual([1, 2, 3]);
    expect(sent.attachments[1]).toMatchObject({ filename: "photo.png", contentType: "image/png" });
  });

  it("computer files only: Resend gets them, and nothing is written to storage or the documents tables", async () => {
    const { res } = await send({}, [file("scan.pdf", "application/pdf", 50), file("id.png", "image/png", 60)]);
    expect(res.status).toBe(200);
    const sent = resendSendMock.mock.calls[0][0];
    expect(sent.attachments.map((a: Row) => a.filename)).toEqual(["scan.pdf", "id.png"]);
    expect(sent.attachments[0].content.byteLength).toBe(50);
    // never stored: no storage write, no read either (there was no EdgeX document), no documents rows
    expect(storageWriteMock).not.toHaveBeenCalled();
    expect(getBytesMock).not.toHaveBeenCalled();
    expect(wrote("applicant_documents")).toBe(false);
    expect(wrote("applicant_document_versions")).toBe(false);
  });

  it("mixed: EdgeX documents first, then computer files; the history keeps names + source, never bytes", async () => {
    const { res } = await send({ attachment_document_ids: [D1] }, [file("extra.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", 70)]);
    expect(res.status).toBe(200);
    const sent = resendSendMock.mock.calls[0][0];
    expect(sent.attachments.map((a: Row) => a.filename)).toEqual(["offer-1.pdf", "extra.docx"]);
    const email = log.find((c) => c.table === "emails" && c.op === "insert")!.payload!;
    expect(email.attachments).toEqual([
      { filename: "offer-1.pdf", size: 3, content_type: "application/pdf", source: "edgex" },
      { filename: "extra.docx", size: 70, content_type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", source: "computer" },
    ]);
    expect(JSON.stringify(log)).not.toContain(Buffer.from([5, 5, 5]).toString("base64"));
    expect(storageWriteMock).not.toHaveBeenCalled();
  });

  it("an email with no attachments is unchanged: no attachments key to Resend, none in the stored row", async () => {
    const { res } = await send({});
    expect(res.status).toBe(200);
    expect("attachments" in resendSendMock.mock.calls[0][0]).toBe(false);
    expect("attachments" in log.find((c) => c.table === "emails" && c.op === "insert")!.payload!).toBe(false);
  });
});

describe("no-reply sender with attachments", () => {
  it("sends EdgeX documents and computer files together", async () => {
    const { res } = await send({ from_account_id: "no-reply", attachment_document_ids: [D1] }, [file("a.pdf", "application/pdf")]);
    expect(res.status).toBe(200);
    const sent = resendSendMock.mock.calls[0][0];
    expect(sent.from).toBe(NO_REPLY.sender.from);
    expect(sent.attachments.map((a: Row) => a.filename)).toEqual(["offer-1.pdf", "a.pdf"]);
  });
});

describe("stub transport (stage)", () => {
  it("accepts attachments, never calls Resend, and still records the email with the file names", async () => {
    process.env.EMAIL_TRANSPORT = "stub";
    const { res } = await send({ attachment_document_ids: [D1] }, [file("a.pdf", "application/pdf")]);
    expect(res.status).toBe(200);
    expect(resendSendMock).not.toHaveBeenCalled();
    const email = log.find((c) => c.table === "emails" && c.op === "insert")!.payload!;
    expect(String(email.provider_message_id)).toMatch(/^stub_/);
    expect(email.attachments).toHaveLength(2);
  });
});

describe("rejected: nothing sent, no provisional thread or token left behind", () => {
  it("over 10 files in total (EdgeX + computer together)", async () => {
    const ids = [D1, D2];
    const files = Array.from({ length: 9 }, (_, i) => file(`f${i}.pdf`, "application/pdf"));
    const { res, json } = await send({ attachment_document_ids: ids }, files);
    expect(res.status).toBe(400);
    expect(json.error.code).toBe("TOO_MANY_ATTACHMENTS");
    nothingLeftBehind();
  });

  it("over 15 MB in total (EdgeX + computer together)", async () => {
    versions[`v-${D1}`].file_size = 9 * MB;
    getBytesMock.mockResolvedValue(new Uint8Array(9 * MB));
    const { res, json } = await send({ attachment_document_ids: [D1] }, [file("big.pdf", "application/pdf", 7 * MB)]);
    expect(res.status).toBe(400);
    expect(json.error.code).toBe("ATTACHMENTS_TOO_LARGE");
    nothingLeftBehind();
  });

  it("a blocked type (.exe)", async () => {
    const { res, json } = await send({}, [file("setup.exe", "application/x-msdownload")]);
    expect(res.status).toBe(400);
    expect(json.error.code).toBe("ATTACHMENT_TYPE_NOT_ALLOWED");
    nothingLeftBehind();
  });

  it("a file renamed to .pdf whose MIME is wrong", async () => {
    const { res, json } = await send({}, [file("invoice.pdf", "application/x-msdownload")]);
    expect(res.status).toBe(400);
    expect(json.error.code).toBe("ATTACHMENT_TYPE_NOT_ALLOWED");
    nothingLeftBehind();
  });

  it("another lead's document is a 404", async () => {
    const { res, json } = await send({ attachment_document_ids: [OTHER_LEAD_DOC] });
    expect(res.status).toBe(404);
    expect(json.error.code).toBe("NOT_FOUND");
    nothingLeftBehind();
  });

  it("another tenant's / unknown / not-visible document (the access gate returns null) is the same 404; the counselor scoping rule still applies", async () => {
    assertDocumentVisibleMock.mockResolvedValue(null);
    const { res } = await send({ attachment_document_ids: [D1] });
    expect(res.status).toBe(404);
    expect(assertDocumentVisibleMock).toHaveBeenCalledWith(expect.anything(), AUTH, D1);   // the same visibility gate as the Gmail path
    nothingLeftBehind();
  });

  it("a lead the counselor may not see is still a 403 before any attachment is read", async () => {
    shouldRestrictMock.mockReturnValue(true);
    leadVisibleMock.mockResolvedValue(false);
    const { res } = await send({ attachment_document_ids: [D1] }, [file("a.pdf", "application/pdf")]);
    expect(res.status).toBe(403);
    expect(getBytesMock).not.toHaveBeenCalled();
    nothingLeftBehind();
  });

  it("EdgeX documents need the documents feature (same gate as Gmail)", async () => {
    getFeatureAccessMock.mockReturnValue(false);
    const { res } = await send({ attachment_document_ids: [D1] });
    expect(res.status).toBe(403);
    nothingLeftBehind();
  });

  it("a storage failure while reading a document sends nothing", async () => {
    getBytesMock.mockRejectedValue(new Error("r2 down"));
    const { res, json } = await send({ attachment_document_ids: [D1] });
    expect(res.status).toBe(502);
    expect(json.error.code).toBe("ATTACHMENT_READ_FAILED");
    nothingLeftBehind();
  });
});

describe("a reply from the company address with attachments", () => {
  it("keeps In-Reply-To / References and carries the files", async () => {
    replyThread = { id: "thread-0", message_count: 1, lead_id: LEAD, contact_id: null, connected_email_account_id: null };
    const { res } = await send(
      { reply_context: { thread_id: "thread-0", in_reply_to: "<prev@mail.admizz.com>", references: ["<first@mail.admizz.com>"] }, attachment_document_ids: [D1] },
      [file("proof.pdf", "application/pdf")],
    );
    expect(res.status).toBe(200);
    const sent = resendSendMock.mock.calls[0][0];
    expect(sent.headers).toEqual({ "In-Reply-To": "<prev@mail.admizz.com>", References: "<first@mail.admizz.com>" });
    expect(sent.attachments.map((a: Row) => a.filename)).toEqual(["offer-1.pdf", "proof.pdf"]);
    expect(log.some((c) => c.table === "email_threads" && c.op === "update")).toBe(true);   // the existing thread is updated, not replaced
  });
});

describe("the 'nothing left behind' checks are meaningful", () => {
  it("a successful send with inbound ON DOES create a provisional thread and a token (so their absence above proves something)", async () => {
    const { res } = await send({ attachment_document_ids: [D1] });
    expect(res.status).toBe(200);
    expect(log.some((c) => c.table === "email_threads" && c.op === "insert")).toBe(true);
    expect(log.some((c) => c.table === "inbound_addresses" && c.op === "insert")).toBe(true);
  });
});
