import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeTables } from "@/lib/sms/test-fake-db";
import type { NextRequest } from "next/server";
import type { AuthContext } from "@/lib/api/auth";

// SMS-PHASE3A-FIXES-BRIEF.md F-3 — the highest-value gaps named in the
// original report: the app-layer idempotency check (replacing the ON
// CONFLICT upsert that 42P10'd against a partial index) had NO test at all,
// reserve-failure-blocks-the-event, and max_recipients_per_blast rejecting
// rather than truncating.

const requireSmsAccessMock = vi.fn();
const resolveAudienceMock = vi.fn();
const loadTenantSmsSettingsMock = vi.fn();
const composeRecipientMessageMock = vi.fn();
const ensureOptOutTokensMock = vi.fn();
const inngestSendMock = vi.fn();

vi.mock("@/lib/sms/api-guard", () => ({ requireSmsAccess: requireSmsAccessMock }));
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn().mockResolvedValue({}), createServiceClient: vi.fn().mockResolvedValue({}) }));
vi.mock("@/lib/sms/audience", () => ({ resolveAudience: resolveAudienceMock }));
vi.mock("@/lib/sms/settings", () => ({ loadTenantSmsSettings: loadTenantSmsSettingsMock, resolveTenantTimezone: () => Promise.resolve("Asia/Kathmandu") }));
vi.mock("@/lib/sms/compose", () => ({ composeRecipientMessage: composeRecipientMessageMock }));
vi.mock("@/lib/sms/optout", () => ({ ensureOptOutTokens: ensureOptOutTokensMock }));
vi.mock("@/lib/inngest/client", () => ({ inngest: { send: inngestSendMock } }));

const AUTH = { userId: "user-1", tenantId: "tenant-1", role: "owner" } as unknown as AuthContext;
const params = Promise.resolve({ id: "blast-1" });

function fakeReq(body?: unknown): NextRequest {
  return { text: () => Promise.resolve(body === undefined ? "" : JSON.stringify(body)) } as unknown as NextRequest;
}

interface ReserveResult {
  ok: boolean;
  balance?: number;
  reserved?: number;
  shortfall?: number;
}

function fakeDb(opts: { blastStatus?: string; maxRecipients?: number; body?: string; failInsertOnce?: boolean; failInsertAlways?: boolean; lostFlip?: boolean } = {}) {
  let insertCallCount = 0;
  let insertFailuresLeft = opts.failInsertOnce ? 1 : 0;
  let reserveResult: ReserveResult = { ok: true, balance: 1000, reserved: 0 };
  const rpcCalls: { fn: string; args: Record<string, unknown> }[] = [];
  const fake = fakeTables({
    sms_blasts: [{ id: "blast-1", body: opts.body ?? "Hi {{first_name}}", audience_filter: null, status: opts.blastStatus ?? "draft", started_at: null, deleted_at: null }],
    sms_messages: [],
  });
  const blastRow = fake.tables.sms_blasts[0];
  fake.hooks.fail = (table, op, values) => {
    // Another request moves the campaign between our lease and our final move.
    if (opts.lostFlip && table === "sms_blasts" && op === "update" && values?.status) blastRow.status = "queued";
    if (table !== "sms_messages" || op !== "insert") return false;
    insertCallCount++;
    return !!opts.failInsertAlways || insertFailuresLeft-- > 0;
  };
  const db = {
    ...fake.db,
    rpc: (fn: string, args: Record<string, unknown>) => {
      rpcCalls.push({ fn, args });
      return Promise.resolve({ data: { ...reserveResult }, error: null });
    },
  };

  return {
    db,
    get messages() {
      return fake.tables.sms_messages;
    },
    insertCallCount: () => insertCallCount,
    rpcCalls,
    setReserveResult: (r: ReserveResult) => {
      reserveResult = r;
    },
    blastRow,
  };
}

function sendableRow(leadId: string) {
  return { leadId, phone: `98000000${leadId}`, phoneE164: `+97798000000${leadId}`, lead: { id: leadId, phone: `+97798000000${leadId}` } };
}

describe("POST /api/v1/sms/blasts/[id]/send", () => {
  beforeEach(() => {
    requireSmsAccessMock.mockReset();
    resolveAudienceMock.mockReset();
    loadTenantSmsSettingsMock.mockReset().mockResolvedValue({
      sender_label: null,
      optout_footer: null,
      timezone: null,
      quiet_hours_start: 8,
      quiet_hours_end: 20,
      quiet_hours_enabled: true,
      max_recipients_per_blast: 500,
      low_credit_threshold: 200,
    });
    composeRecipientMessageMock.mockReset().mockImplementation((_settings, _body, row) => ({
      text: `rendered for ${row.leadId}`,
      segments: { encoding: "gsm7", chars: 20, segments: 1, credits: 1, charsRemaining: 140 },
    }));
    // Bulk token map — one fake token per phone, keyed the way route.ts reads
    // it back (tokenByPhone.get(row.phoneE164)). §F2: no per-recipient DB
    // round trip left on this path, so this mock is synchronous-shaped too.
    ensureOptOutTokensMock.mockReset().mockImplementation(async (_db, recipients: { phoneE164: string }[]) => {
      const map = new Map<string, string>();
      for (const r of recipients) map.set(r.phoneE164, `token-${r.phoneE164}`);
      return map;
    });
    inngestSendMock.mockReset().mockResolvedValue(undefined);
  });

  it("a re-POST of a draft replaces its rows instead of duplicating them", async () => {
    const fake = fakeDb();
    requireSmsAccessMock.mockResolvedValue({ ok: true, auth: AUTH, db: fake.db });
    resolveAudienceMock.mockResolvedValue({
      ok: true,
      audience: { matched: 2, sendable: [sendableRow("1"), sendableRow("2")], suppressed: [], excluded: { noPhone: 0, foreignNumber: 0, malformed: 0, suppressed: 0, duplicatePhone: 0 } },
    });
    const { POST } = await import("./route");

    expect((await POST(fakeReq(), { params })).status).toBe(200);
    Object.assign(fake.blastRow, { status: "draft", started_at: null });
    expect((await POST(fakeReq(), { params })).status).toBe(200);
    expect(fake.messages).toHaveLength(2);
  });

  it("a reserve failure blocks the send — returns the shortfall and emits NO Inngest event", async () => {
    const fake = fakeDb();
    fake.setReserveResult({ ok: false, balance: 3, shortfall: 7 });
    requireSmsAccessMock.mockResolvedValue({ ok: true, auth: AUTH, db: fake.db });
    resolveAudienceMock.mockResolvedValue({
      ok: true,
      audience: { matched: 1, sendable: [sendableRow("1")], suppressed: [], excluded: { noPhone: 0, foreignNumber: 0, malformed: 0, suppressed: 0, duplicatePhone: 0 } },
    });
    const { POST } = await import("./route");

    const res = await POST(fakeReq(), { params });
    const json = await res.json();

    expect(res.status).toBe(422);
    expect(json.error.code).toBe("INSUFFICIENT_CREDITS");
    expect(json.error.details).toMatchObject({ shortfall: 7, balance: 3 });
    expect(inngestSendMock).not.toHaveBeenCalled();
    // Rows were still materialized (order is fixed: cap -> materialize -> reserve;
    // the cap passed here, so materialization ran before the reserve failure).
    expect(fake.messages).toHaveLength(1);
  });

  it("max_recipients_per_blast REJECTS BEFORE materializing any row — no reserve, no Inngest event (§F1)", async () => {
    // BLAST-F1-F2-FIX-BRIEF.md §F1: the cap check used to run AFTER
    // compose/materialize, so an over-cap call still wrote every row as
    // 'queued' before 422ing (the rows were never rolled back). The fix
    // moves the check before any row is written — this is the required
    // "over-cap send → 422 and sms_messages row count for that blast is 0" test.
    const fake = fakeDb();
    loadTenantSmsSettingsMock.mockResolvedValue({
      sender_label: null,
      optout_footer: null,
      timezone: null,
      quiet_hours_start: 8,
      quiet_hours_end: 20,
      quiet_hours_enabled: true,
      max_recipients_per_blast: 1,
      low_credit_threshold: 200,
    });
    requireSmsAccessMock.mockResolvedValue({ ok: true, auth: AUTH, db: fake.db });
    resolveAudienceMock.mockResolvedValue({
      ok: true,
      audience: { matched: 2, sendable: [sendableRow("1"), sendableRow("2")], suppressed: [], excluded: { noPhone: 0, foreignNumber: 0, malformed: 0, suppressed: 0, duplicatePhone: 0 } },
    });
    const { POST } = await import("./route");

    const res = await POST(fakeReq(), { params });
    const json = await res.json();

    expect(res.status).toBe(422);
    expect(json.error.code).toBe("MAX_RECIPIENTS_EXCEEDED");
    expect(json.error.details).toMatchObject({ count: 2, max: 1 });
    // Nothing materialized — the pre-fix bug wrote both rows before 422ing.
    expect(fake.messages).toHaveLength(0);
    expect(fake.insertCallCount()).toBe(0);
    // Cap check happens BEFORE reserve — no RPC call, no event.
    expect(fake.rpcCalls).toHaveLength(0);
    expect(inngestSendMock).not.toHaveBeenCalled();
  });

  it("regression: an over-cap send followed by a shrunk retry reserves/dispatches ONLY the shrunk audience (§F1 retry-after-shrink bypass)", async () => {
    // The confirmed bypass chain (BLAST-F1-F2-FIX-BRIEF.md §F1): call 1 over
    // cap used to materialize the FULL audience as 'queued' before 422ing;
    // call 2 with a shrunk audience saw every lead as already-materialized
    // (nothing new to compose), so the cap check passed against the SHRUNK
    // count while the credit reserve and dispatcher still covered the
    // ORIGINAL full audience. With the fix, call 1 materializes nothing, so
    // call 2 has no leftover rows to slip past the cap on.
    const fake = fakeDb();
    loadTenantSmsSettingsMock.mockResolvedValue({
      sender_label: null,
      optout_footer: null,
      timezone: null,
      quiet_hours_start: 8,
      quiet_hours_end: 20,
      quiet_hours_enabled: true,
      max_recipients_per_blast: 1,
      low_credit_threshold: 200,
    });
    requireSmsAccessMock.mockResolvedValue({ ok: true, auth: AUTH, db: fake.db });
    const { POST } = await import("./route");

    // Call 1: audience of 3 vs cap 1 → 422, nothing materialized.
    resolveAudienceMock.mockResolvedValue({
      ok: true,
      audience: {
        matched: 3,
        sendable: [sendableRow("1"), sendableRow("2"), sendableRow("3")],
        suppressed: [],
        excluded: { noPhone: 0, foreignNumber: 0, malformed: 0, suppressed: 0, duplicatePhone: 0 },
      },
    });
    const first = await POST(fakeReq(), { params });
    expect(first.status).toBe(422);
    expect(fake.messages).toHaveLength(0);
    expect(fake.rpcCalls).toHaveLength(0);
    expect(inngestSendMock).not.toHaveBeenCalled();

    // Call 2 (shrunk): audience of 1, under the cap.
    resolveAudienceMock.mockResolvedValue({
      ok: true,
      audience: { matched: 1, sendable: [sendableRow("1")], suppressed: [], excluded: { noPhone: 0, foreignNumber: 0, malformed: 0, suppressed: 0, duplicatePhone: 0 } },
    });
    const second = await POST(fakeReq(), { params });
    const json = (await second.json()) as { data: { blast: { reserved_credits: number; recipients_total: number } } };

    expect(second.status).toBe(200);
    expect(fake.messages).toHaveLength(1); // only the shrunk audience — never the original 3
    expect(json.data.blast.reserved_credits).toBe(1); // reserved for 1, not the original 3
    expect(json.data.blast.recipients_total).toBe(1);
    expect(inngestSendMock).toHaveBeenCalledTimes(1);
  });

  it("rejects a whitespace-only body — 3B's ' ' draft placeholder must never be sendable", async () => {
    const fake = fakeDb({ body: "   " });
    requireSmsAccessMock.mockResolvedValue({ ok: true, auth: AUTH, db: fake.db });
    const { POST } = await import("./route");

    const res = await POST(fakeReq(), { params });
    const json = await res.json();

    expect(res.status).toBe(422);
    expect(json.error.code).toBe("VALIDATION_ERROR");
    expect(resolveAudienceMock).not.toHaveBeenCalled();
    expect(inngestSendMock).not.toHaveBeenCalled();
  });

  it("chunks a large audience into multiple insert calls instead of one giant request", async () => {
    // Reproduces the live failure shape (2026-09-06): an 828-recipient SMS
    // blast failed at "Failed to materialize recipient rows" from a single
    // unchunked insert(). 450 rows here forces MATERIALIZE_CHUNK_SIZE=200 to
    // split into 3 calls (200 + 200 + 50).
    const fake = fakeDb();
    requireSmsAccessMock.mockResolvedValue({ ok: true, auth: AUTH, db: fake.db });
    const sendable = Array.from({ length: 450 }, (_, i) => sendableRow(String(i)));
    resolveAudienceMock.mockResolvedValue({
      ok: true,
      audience: { matched: 450, sendable, suppressed: [], excluded: { noPhone: 0, foreignNumber: 0, malformed: 0, suppressed: 0, duplicatePhone: 0 } },
    });
    const { POST } = await import("./route");

    const res = await POST(fakeReq(), { params });

    expect(res.status).toBe(200);
    expect(fake.messages).toHaveLength(450); // every row landed, none dropped by chunking
    expect(fake.insertCallCount()).toBe(3); // never one call for the whole audience
  });

  it("retries a chunk that fails transiently, and still succeeds", async () => {
    const fake = fakeDb({ failInsertOnce: true });
    requireSmsAccessMock.mockResolvedValue({ ok: true, auth: AUTH, db: fake.db });
    resolveAudienceMock.mockResolvedValue({
      ok: true,
      audience: { matched: 2, sendable: [sendableRow("1"), sendableRow("2")], suppressed: [], excluded: { noPhone: 0, foreignNumber: 0, malformed: 0, suppressed: 0, duplicatePhone: 0 } },
    });
    const { POST } = await import("./route");

    const res = await POST(fakeReq(), { params });

    expect(res.status).toBe(200); // the transient failure was retried, not surfaced to the caller
    expect(fake.messages).toHaveLength(2); // no rows lost
    expect(fake.insertCallCount()).toBe(2); // 1 failed attempt + 1 successful retry
  });

  it("gives up after exhausting retries and returns a response with a log-correlatable ref", async () => {
    const fake = fakeDb({ failInsertAlways: true });
    requireSmsAccessMock.mockResolvedValue({ ok: true, auth: AUTH, db: fake.db });
    resolveAudienceMock.mockResolvedValue({
      ok: true,
      audience: { matched: 1, sendable: [sendableRow("1")], suppressed: [], excluded: { noPhone: 0, foreignNumber: 0, malformed: 0, suppressed: 0, duplicatePhone: 0 } },
    });
    const { POST } = await import("./route");

    const res = await POST(fakeReq(), { params });
    const json = (await res.json()) as { error: { message: string } };

    expect(res.status).toBe(503);
    // A future incident must be findable in logs without a timestamp guess —
    // the exact gap that made the 2026-09-06 prod failures unrecoverable.
    expect(json.error.message).toMatch(/ref: [0-9a-f-]{36}/);
    expect(fake.messages).toHaveLength(0); // nothing landed — a retry can safely re-attempt every row
  });

  const onePerson = () =>
    resolveAudienceMock.mockResolvedValue({
      ok: true,
      audience: { matched: 1, sendable: [sendableRow("1")], suppressed: [], excluded: { noPhone: 0, foreignNumber: 0, malformed: 0, suppressed: 0, duplicatePhone: 0 } },
    });

  const inNepal = (ms: number) => new Date(Date.now() + ms + 345 * 60_000).toISOString().slice(0, 16);

  async function post(body: unknown, opts?: Parameters<typeof fakeDb>[0]) {
    const fake = fakeDb(opts);
    requireSmsAccessMock.mockResolvedValue({ ok: true, auth: AUTH, db: fake.db });
    onePerson();
    const { POST } = await import("./route");
    const res = await POST(fakeReq(body), { params });
    return { res, fake };
  }

  it.each([
    ["too soon", () => inNepal(60_000), "SCHEDULE_TOO_SOON"],
    ["too far", () => inNepal(91 * 86_400_000), "SCHEDULE_TOO_FAR"],
    ["not a real date", () => "2027-02-30T10:00", "VALIDATION_ERROR"],
    ["not a time at all", () => null, "VALIDATION_ERROR"],
  ])("a time that is %s writes no rows and holds no credits", async (_name, time, code) => {
    const { res, fake } = await post({ send_at_local: time() });
    expect((await res.json()).error.code).toBe(code);
    expect(fake.messages).toHaveLength(0);
    expect(fake.rpcCalls).toHaveLength(0);
    expect(fake.blastRow.status).toBe("draft");
  });

  it("scheduling saves the people and holds the credits, but emits no event", async () => {
    const local = inNepal(86_400_000);
    const { res, fake } = await post({ send_at_local: local });
    expect(res.status).toBe(200);
    expect(fake.messages).toHaveLength(1);
    expect(fake.rpcCalls.map((c) => c.fn)).toEqual(["sms_credits_reserve"]);
    expect(fake.blastRow).toMatchObject({ status: "scheduled", started_at: null, scheduled_for: new Date(`${local}+05:45`).toISOString() });
    expect(inngestSendMock).not.toHaveBeenCalled();
  });

  it("send now still queues and emits the event", async () => {
    const { res, fake } = await post(undefined);
    expect(res.status).toBe(200);
    expect(fake.blastRow).toMatchObject({ status: "queued", scheduled_for: null });
    expect(inngestSendMock).toHaveBeenCalledWith({ name: "sms/blast.send", data: { tenantId: "tenant-1", blastId: "blast-1", stamp: fake.blastRow.started_at } });
  });

  it("if another request moved it first: 409 and no event", async () => {
    const { res } = await post(undefined, { lostFlip: true });
    expect(res.status).toBe(409);
    expect(inngestSendMock).not.toHaveBeenCalled();
  });

  it("if the event cannot be sent it goes back to draft, so it can be retried", async () => {
    inngestSendMock.mockRejectedValue(new Error("down"));
    const fake = fakeDb();
    requireSmsAccessMock.mockResolvedValue({ ok: true, auth: AUTH, db: fake.db });
    onePerson();
    const { POST } = await import("./route");
    await expect(POST(fakeReq(), { params })).rejects.toThrow("down");
    expect(fake.blastRow.status).toBe("draft");
  });
});
