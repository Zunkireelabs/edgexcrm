// EDGEX-183: attaching a lead's saved documents to a Gmail send. Real attachment resolver; the access gate,
// storage, Gmail client and database are faked.
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { AuthContext } from "@/lib/api/auth";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

const authenticateRequestMock = vi.fn();
const scopedClientMock = vi.fn();
const getFeatureAccessMock = vi.fn((..._a: unknown[]) => true);
const sendMessageMock = vi.fn();
const assertDocumentVisibleMock = vi.fn();
const getBytesMock = vi.fn();

vi.mock("@/lib/api/auth", () => ({ authenticateRequest: authenticateRequestMock }));
vi.mock("@/industries/_loader", () => ({ getFeatureAccess: (...a: unknown[]) => getFeatureAccessMock(...a) }));
vi.mock("@/lib/api/rate-limit", () => ({
  checkRateLimit: async () => ({ allowed: true, remaining: 10, limit: 10, resetAt: 0, retryAfterSeconds: 0 }),
  EMAIL_SEND_LIMIT: { maxRequests: 30, windowMs: 60_000 },
}));
vi.mock("@/lib/supabase/scoped", () => ({ scopedClient: scopedClientMock }));
vi.mock("@/industries/_shared/features/email/lib/gmail-client", () => ({ sendMessage: (a: unknown, b: unknown) => sendMessageMock(a, b) }));
vi.mock("@/industries/_shared/features/email/lib/token-crypto", () => ({
  decryptAccountTokens: (row: Row) => row,
  persistRefreshedToken: async () => {},
}));
vi.mock("@/lib/api/audit", () => ({ emitEvent: async () => "e1" }));
vi.mock("@/lib/documents/access", () => ({ assertDocumentVisible: (...a: unknown[]) => assertDocumentVisibleMock(...a) }));
vi.mock("@/lib/documents/storage/r2-provider", () => ({ getDocumentStorageProvider: () => ({ getBytes: (k: string) => getBytesMock(k) }) }));
const handleCompanySendMock = vi.fn(async () => new Response(JSON.stringify({ data: { ok: true } }), { status: 200 }));
vi.mock("@/lib/email/company-send", () => ({ handleCompanySend: (...a: unknown[]) => handleCompanySendMock(...(a as [])) }));

const AUTH = { userId: "user-1", email: "m@admizz.org", tenantId: "t1", role: "counselor", industryId: "education_consultancy", permissions: {} } as unknown as AuthContext;
const ACCOUNT = { id: "11111111-1111-1111-1111-111111111111", user_id: "user-1", provider: "gmail", email: "m@admizz.org", display_name: "M", refresh_token: "r" };
const LEAD = "22222222-2222-2222-2222-222222222222";
const D1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1";
const D2 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2";

let versions: Record<string, Row>;
let insertedEmails: Row[];

function fakeDb() {
  return {
    from(table: string) {
      if (table === "connected_email_accounts") return { select: () => ({ eq: () => ({ eq: () => ({ single: async () => ({ data: ACCOUNT, error: null }) }) }) }) };
      if (table === "leads") return { select: () => ({ eq: () => ({ single: async () => ({ data: { first_name: "Asha", last_name: "K" } }) }) }) };
      if (table === "applicant_document_versions")
        return { select: () => ({ eq: (_c: string, id: string) => ({ maybeSingle: async () => ({ data: versions[id] ?? null }) }) }) };
      if (table === "email_threads")
        return { insert: () => ({ select: () => ({ single: async () => ({ data: { id: "th-1" }, error: null }) }) }), delete: () => ({ eq: async () => ({}) }) };
      if (table === "emails")
        return { insert: (row: Row) => ({ select: () => ({ single: async () => { insertedEmails.push(row); return { data: { id: "em-1" }, error: null }; } }) }) };
      throw new Error(`unexpected table ${table}`);
    },
    raw: () => ({}),
  };
}

const doc = (id: string, over: Row = {}) => ({
  document: { id, lead_id: LEAD, name: `name-${id}`, original_filename: `offer-${id}.pdf`, mime_type: "application/pdf", file_size: 1000, current_version_id: `v-${id}`, ...over },
  lead: { id: LEAD },
});

const req = (body: Row) => ({ json: async () => body }) as unknown as Request;
const base = { from_account_id: ACCOUNT.id, subject: "Offer", body_html: "<p>Hi</p>", to: ["s@example.com"], lead_id: LEAD };

beforeEach(() => {
  delete process.env.EDGEX_INBOUND_ENABLED;
  insertedEmails = [];
  versions = {
    [`v-${D1}`]: { id: `v-${D1}`, document_id: D1, storage_key: "key/d1", file_size: 1000, mime_type: "application/pdf" },
    [`v-${D2}`]: { id: `v-${D2}`, document_id: D2, storage_key: "key/d2", file_size: 2000, mime_type: "image/png" },
  };
  authenticateRequestMock.mockReset().mockResolvedValue(AUTH);
  getFeatureAccessMock.mockReset().mockReturnValue(true);
  scopedClientMock.mockReset().mockResolvedValue(fakeDb());
  sendMessageMock.mockReset().mockResolvedValue({ gmail_message_id: "g1", gmail_thread_id: "gt1", rfc_message_id: "<m@x>", refreshed_credentials: null });
  assertDocumentVisibleMock.mockReset().mockImplementation(async (_db: unknown, _auth: unknown, id: string) => (id === D1 || id === D2 ? doc(id) : null));
  getBytesMock.mockReset().mockImplementation(async (k: string) => new Uint8Array(k === "key/d1" ? [1, 2, 3] : [9, 9]));
  handleCompanySendMock.mockClear();
});

async function post(body: Row) {
  const { POST } = await import("./route");
  const res = await POST(req(body));
  return { res, json: await res.json() };
}

describe("POST /api/v1/email/send — attachments", () => {
  it("attaches an allowed document: filename, type and bytes reach sendMessage", async () => {
    const { res } = await post({ ...base, attachment_document_ids: [D1, D2] });
    expect(res.status).toBe(200);
    const args = sendMessageMock.mock.calls[0][1] as Row;
    expect(args.attachments).toHaveLength(2);
    expect(args.attachments[0]).toMatchObject({ filename: `offer-${D1}.pdf`, contentType: "application/pdf" });
    expect([...args.attachments[0].content]).toEqual([1, 2, 3]);
    expect(args.attachments[1]).toMatchObject({ filename: `offer-${D2}.pdf`, contentType: "image/png" });
    expect(insertedEmails).toHaveLength(1);
  });

  it("dedupes repeated ids", async () => {
    await post({ ...base, attachment_document_ids: [D1, D1] });
    expect((sendMessageMock.mock.calls[0][1] as Row).attachments).toHaveLength(1);
  });

  it("a document of another lead is rejected with the same not-found, nothing sent", async () => {
    assertDocumentVisibleMock.mockImplementation(async (_d: unknown, _a: unknown, id: string) => doc(id, { lead_id: "other-lead" }));
    const { res, json } = await post({ ...base, attachment_document_ids: [D1] });
    expect(res.status).toBe(404);
    expect(json.error.message).toBe("Attachment not found");
    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(getBytesMock).not.toHaveBeenCalled();
  });

  it("another tenant / unknown / deleted / not visible (the gate returns null) all look the same", async () => {
    assertDocumentVisibleMock.mockResolvedValue(null);
    const a = await post({ ...base, attachment_document_ids: [D1] });
    const b = await post({ ...base, attachment_document_ids: ["bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"] });
    expect(a.res.status).toBe(404);
    expect(b.json).toEqual(a.json);
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it("a document with no current version is not found", async () => {
    assertDocumentVisibleMock.mockImplementation(async (_d: unknown, _a: unknown, id: string) => doc(id, { current_version_id: null }));
    const { res } = await post({ ...base, attachment_document_ids: [D1] });
    expect(res.status).toBe(404);
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it("attachments need a lead: none given and no thread lead -> not found", async () => {
    const { lead_id: _omit, ...noLead } = base;
    void _omit;
    const { res } = await post({ ...noLead, attachment_document_ids: [D1] });
    expect(res.status).toBe(404);
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it("over 10 files is rejected", async () => {
    const ids = Array.from({ length: 11 }, (_, i) => `aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa${String(i).padStart(2, "0")}`);
    const { res, json } = await post({ ...base, attachment_document_ids: ids });
    expect(res.status).toBe(400);
    expect(json.error.code).toBe("TOO_MANY_ATTACHMENTS");
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it("not an array of uuids is a validation error", async () => {
    const a = await post({ ...base, attachment_document_ids: "nope" });
    const b = await post({ ...base, attachment_document_ids: ["not-a-uuid"] });
    expect(a.res.status).toBe(422);
    expect(b.res.status).toBe(422);
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it("over 15 MB total (by the records) is rejected BEFORE any byte is read", async () => {
    versions[`v-${D1}`].file_size = 10 * 1024 * 1024;
    versions[`v-${D2}`].file_size = 6 * 1024 * 1024;
    const { res, json } = await post({ ...base, attachment_document_ids: [D1, D2] });
    expect(res.status).toBe(400);
    expect(json.error.message).toContain("15 MB");
    expect(getBytesMock).not.toHaveBeenCalled();
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it("over 15 MB on the ACTUAL bytes is rejected too (records understated the size)", async () => {
    getBytesMock.mockImplementation(async () => new Uint8Array(16 * 1024 * 1024));
    const { res } = await post({ ...base, attachment_document_ids: [D1] });
    expect(res.status).toBe(400);
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it("a storage read failure fails the request and sends NOTHING", async () => {
    getBytesMock.mockImplementation(async (k: string) => { if (k === "key/d2") throw new Error("r2 down"); return new Uint8Array([1]); });
    const { res, json } = await post({ ...base, attachment_document_ids: [D1, D2] });
    expect(res.status).toBe(502);
    expect(json.error.code).toBe("ATTACHMENT_READ_FAILED");
    expect(sendMessageMock).not.toHaveBeenCalled();
    expect(insertedEmails).toHaveLength(0);
  });

  it("the documents feature gate applies when attachments are present", async () => {
    getFeatureAccessMock.mockImplementation((_i: unknown, f: unknown) => f !== "applicant-documents");
    const { res } = await post({ ...base, attachment_document_ids: [D1] });
    expect(res.status).toBe(403);
    expect(sendMessageMock).not.toHaveBeenCalled();
  });

  it("no attachments: the payload to sendMessage is unchanged (no attachments key) and no document code runs", async () => {
    const { res } = await post({ ...base });
    expect(res.status).toBe(200);
    const args = sendMessageMock.mock.calls[0][1] as Row;
    expect("attachments" in args).toBe(false);
    expect(assertDocumentVisibleMock).not.toHaveBeenCalled();
    const empty = await post({ ...base, attachment_document_ids: [] });
    expect(empty.res.status).toBe(200);
    expect("attachments" in (sendMessageMock.mock.calls[1][1] as Row)).toBe(false);
    expect(getFeatureAccessMock.mock.calls.some((c) => c[1] === "applicant-documents")).toBe(false);
  });

  it("company sender + attachments is handed to the company path with the body (EDGEX-202: no longer refused)", async () => {
    const { res } = await post({ ...base, from_account_id: "company", attachment_document_ids: [D1] });
    expect(res.status).toBe(200);
    expect(handleCompanySendMock).toHaveBeenCalledTimes(1);
    const noReply = await post({ ...base, from_account_id: "no-reply", attachment_document_ids: [D1] });
    expect(noReply.res.status).toBe(200);
    expect(handleCompanySendMock).toHaveBeenCalledTimes(2);
  });

  it("company sender WITHOUT attachments still goes to the company path", async () => {
    const { res } = await post({ ...base, from_account_id: "company" });
    expect(res.status).toBe(200);
    expect(handleCompanySendMock).toHaveBeenCalledTimes(1);
  });
});
