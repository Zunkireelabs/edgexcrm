// EDGEX-329: one problem never stops the others, and nobody gets the same campaign twice.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { resolveAudienceMock, sendMock, authMock, providerMock, tokenMock } = vi.hoisted(() => ({
  resolveAudienceMock: vi.fn(),
  sendMock: vi.fn(),
  authMock: vi.fn(),
  providerMock: vi.fn(),
  tokenMock: vi.fn(),
}));

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let down = false;
/** The error a recipient write should answer with, if any. */
let failWrite: (rows: Row[]) => { code?: string; message: string } | null;

/** A small in-memory PostgREST; when `down`, every read and write answers with an error. */
function from(table: string) {
  const filters: ((r: Row) => boolean)[] = [];
  let patch: Row | null = null;
  const run = () => {
    if (down) return { data: null, error: { message: "connection refused" } };
    const hit = tables[table].filter((r) => filters.every((f) => f(r)));
    if (patch) hit.forEach((r) => Object.assign(r, patch));
    return { data: hit.map((r) => ({ ...r })), error: null };
  };
  const page = (a: number, b: number) => {
    const r = run();
    return Promise.resolve({ ...r, data: r.data?.slice(a, b) ?? null });
  };
  const q = {
    select: () => q,
    order: () => q,
    eq: (c: string, v: unknown) => (filters.push((r) => c === "tenant_id" || r[c] === v), q),
    neq: (c: string, v: unknown) => (filters.push((r) => r[c] !== v), q),
    in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), q),
    lte: (c: string, v: string) => (filters.push((r) => r[c] != null && String(r[c]) <= v), q),
    is: (c: string, v: unknown) => (filters.push((r) => (r[c] ?? null) === v), q),
    limit: (n: number) => page(0, n),
    range: (a: number, b: number) => page(a, b + 1),
    update: (p: Row) => ((patch = p), q),
    upsert: (rows: Row[]) => {
      const error = down ? { message: "TypeError: fetch failed" } : failWrite(rows);
      if (error) return Promise.resolve({ data: null, error });
      for (const row of rows) {
        if (!tables[table].some((r) => r.lead_id === row.lead_id)) tables[table].push({ id: `m-${row.lead_id}`, created_at: new Date().toISOString(), ...row });
      }
      return Promise.resolve({ data: null, error: null });
    },
    maybeSingle: () => {
      const r = run();
      return Promise.resolve({ ...r, data: r.data?.[0] ?? null });
    },
    then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad),
  };
  return q;
}
const db = { from, raw: () => ({ from }) };

vi.mock("@/lib/supabase/scoped", () => ({ scopedClientForTenant: async () => db }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: async () => db }));
vi.mock("@/lib/api/auth", () => ({ buildUserAuthContext: authMock, buildUserAuthContextStrict: authMock }));
vi.mock("@/lib/email/outbound/audience", () => ({ resolveAudience: resolveAudienceMock }));
vi.mock("@/lib/email/outbound/send", () => ({ sendQueuedEmailBatch: sendMock }));
// The real send, for the tests that hand sendMock over to it, with its outside calls replaced.
vi.mock("@/lib/email/sender", () => ({ resolveTenantSender: async () => ({ from: "Co <no-reply@example.com>", orgName: "Co", companyName: "Co" }) }));
vi.mock("@/lib/email/index", async (original) => ({ ...(await original<object>()), getResendClient: () => ({ emails: { send: providerMock } }) }));
vi.mock("@/lib/email/outbound/env-guard", () => ({ applyEmailEnvGuard: (to: string, subject: string) => ({ to: [to], subject }) }));
vi.mock("@/lib/email/outbound/suppression", () => ({ loadSuppressedEmails: async () => new Set(), normalizeEmail: (e: string) => e }));
vi.mock("@/lib/email/outbound/unsubscribe", () => ({ getOrCreateUnsubscribeToken: tokenMock, unsubscribeUrl: () => "https://example.com/u", injectUnsubscribe: (html: string) => html }));
vi.mock("@/lib/email/outbound/cap", () => ({ getDailyCapStatus: async () => ({ dailyCap: 100, sentToday: 0, remaining: 100 }) }));
vi.mock("@/lib/email/outbound/rate-limit", () => ({ acquireResendRateLimitSlot: async () => {} }));
vi.mock("@/lib/email/outbound/transport", () => ({ getEmailTransportMode: () => "resend", sendStubEmail: vi.fn() }));
vi.mock("@/lib/email/outbound/reply-capture", () => ({ provisionBulkReplyCapture: async () => new Map(), finalizeBulkReplyCapture: async () => {}, parseFromHeader: () => ({}) }));

import { processOneBlast, runEmailBlastQueue } from "./blast-runner";

const person = (i: number) => ({ leadId: `l${i}`, email: `p${i}@example.com`, lead: { id: `l${i}`, email: `p${i}@example.com`, first_name: "A" } });
const people = (n: number) => ({ ok: true, audience: { matched: n, sendable: Array.from({ length: n }, (_, i) => person(i)), suppressed: [], excluded: {} } });
const blast = () => tables.email_blasts[0];
const messages = () => tables.email_messages;
const MIN = 60_000;

/** Runs a pass with the retry waits skipped. */
async function pass<T>(run: Promise<T>): Promise<T> {
  await vi.runAllTimersAsync();
  return run;
}
const sendNow = () => pass(processOneBlast("t", "b1", "owner-1"));
const timer = () => pass(runEmailBlastQueue());
/** The rows of the third group of 100. */
const inThirdGroup = (rows: Row[]) => rows.some((r) => Number(String(r.lead_id).slice(1)) >= 200 && Number(String(r.lead_id).slice(1)) < 300);

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as { __edgexEmailBuildWaits?: Map<string, number> }).__edgexEmailBuildWaits?.clear();
  down = false;
  failWrite = () => null;
  providerMock.mockReset().mockImplementation(() => new Promise((done) => setTimeout(() => done({ data: { id: "p" }, error: null }), 50)));
  tokenMock.mockReset().mockResolvedValue("tok");
  tables = {
    email_blasts: [
      { id: "b1", tenant_id: "t", name: "C", status: "queued", scheduled_for: null, scheduled_by: "owner-1", started_at: new Date().toISOString(), deleted_at: null, subject_template: "Hi", body_template: "<p>Hi</p>", from_name_override: null, audience_filter: null, recipients_total: 0, failure_reason: null },
    ],
    email_messages: [],
    tenant_email_settings: [{ max_recipients_per_blast: 5000 }],
    tenants: [{ id: "t", name: "Co" }],
  };
  authMock.mockReset().mockResolvedValue({ userId: "owner-1", tenantId: "t", role: "owner", industryId: "general", positionSlug: null, branchId: null, permissions: { leadScope: "all", pipelineAccess: "all" } });
  resolveAudienceMock.mockReset().mockResolvedValue(people(3050));
  sendMock.mockReset().mockImplementation(async (_t: string, ids: string[]) => {
    const wanted = new Set(ids);
    messages().filter((m) => wanted.has(m.id as string)).forEach((m) => (m.status = "sent"));
    return { sent: ids.length, failed: 0, suppressed: 0, throttled: 0 };
  });
});
afterEach(() => vi.useRealTimers());

describe("saving the list", () => {
  const TROUBLE = [
    ["a statement timeout", { code: "57014", message: "canceling statement due to statement timeout" }],
    ["a dropped connection", { message: "TypeError: fetch failed, NGHTTP2_ENHANCE_YOUR_CALM" }],
    ["a 521 page", { message: "<!DOCTYPE html><title>521: Web server is down</title>" }],
    ["a stale schema cache", { code: "PGRST002", message: "Could not query the database for the schema cache" }],
  ] as const;
  const BAD_DATA = { code: "22021", message: "invalid byte sequence" };
  const REFUSED = { code: "23514", message: "violates check constraint" };

  it("3,050 people, group 3 fails once: all are saved and sent", async () => {
    let failed = false;
    failWrite = (rows) => (!failed && inThirdGroup(rows) && (failed = true) ? { message: "fetch failed" } : null);
    await sendNow();
    expect(messages()).toHaveLength(3050);
    expect(blast()).toMatchObject({ status: "sent", recipients_total: 3050, recipients_sent: 3050 });
  });

  it("one bad person: everyone else is saved, that one is left out with a reason", async () => {
    failWrite = (rows) => (rows.some((r) => r.lead_id === "l250" && r.status === "queued") ? BAD_DATA : null);
    await sendNow();
    expect(messages().filter((m) => m.status === "sent")).toHaveLength(3049);
    expect(messages().find((m) => m.lead_id === "l250")).toMatchObject({ status: "failed", body_html: "", error_message: "We could not add this person to the campaign." });
    expect(blast()).toMatchObject({ status: "partially_failed", recipients_failed: 1 });
  });

  it.each(TROUBLE)("%s that lasts: nobody is left out and nothing is sent until the timer finishes the list", async (_name, error) => {
    failWrite = (rows) => (inThirdGroup(rows) ? error : null);
    await sendNow();
    expect(sendMock).not.toHaveBeenCalled();
    expect(messages()).toHaveLength(200);

    // Long past 10 minutes, still failing: a part list is not sent.
    await vi.advanceTimersByTimeAsync(30 * MIN);
    await timer();
    expect(sendMock).not.toHaveBeenCalled();
    expect(blast().status).toBe("queued");

    failWrite = () => null;
    await vi.advanceTimersByTimeAsync(2 * MIN);
    await timer();
    expect(new Set(messages().map((m) => m.to_email)).size).toBe(3050);
    expect(messages()).toHaveLength(3050);
    expect(blast()).toMatchObject({ status: "sent", recipients_total: 3050, failure_reason: null, scheduled_for: null });
  });

  it("a group too slow to save in one go is saved in smaller pieces", async () => {
    failWrite = (rows) => (rows.length > 30 ? { code: "57014", message: "statement timeout" } : null);
    resolveAudienceMock.mockResolvedValue(people(250));
    await sendNow();
    expect(messages().filter((m) => m.status === "sent")).toHaveLength(250);
  });

  it("refused rows wait 10 minutes from the last saved group, then the rest is sent with the count missing", async () => {
    failWrite = (rows) => (rows.some((r) => Number(String(r.lead_id).slice(1)) >= 200) ? REFUSED : null);
    await sendNow();
    expect(messages()).toHaveLength(200);

    await vi.advanceTimersByTimeAsync(8 * MIN);
    await timer();
    expect(sendMock).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(10 * MIN);
    await timer();
    expect(messages().filter((m) => m.status === "sent")).toHaveLength(200);
    expect(blast()).toMatchObject({ status: "sent", recipients_total: 200, failure_reason: "2,850 people were not added to this campaign, because saving the list did not finish." });
  });

  it("an address already saved is not saved again under another person", async () => {
    resolveAudienceMock.mockResolvedValue(people(1));
    tables.email_messages.push({ id: "old", lead_id: "other", to_email: "p0@example.com", status: "queued", source: "blast", source_id: "b1" });
    await sendNow();
    expect(messages()).toHaveLength(1);
  });

  it("the limit counts the people already saved", async () => {
    tables.tenant_email_settings = [{ max_recipients_per_blast: 2 }];
    resolveAudienceMock.mockResolvedValue(people(2));
    tables.email_messages.push({ id: "old", lead_id: "gone", to_email: "gone@example.com", status: "queued", source: "blast", source_id: "b1" });
    await sendNow();
    expect(blast().status).toBe("failed");
    expect(sendMock).not.toHaveBeenCalled();
  });
});

describe("closing", () => {
  it("rows still sending keep the campaign open, and the next pass closes it", async () => {
    resolveAudienceMock.mockResolvedValue(people(2));
    sendMock.mockImplementationOnce(async () => {
      messages()[0].status = "sent";
      messages()[1].status = "sending";
      return { sent: 1, failed: 0, suppressed: 0, throttled: 0 };
    }).mockImplementationOnce(async () => ({ sent: 0, failed: 0, suppressed: 0, throttled: 0 })); // not stale yet
    await sendNow();
    expect(blast()).toMatchObject({ status: "sending", recipients_sent: 1 });
    await timer();
    expect(blast().status).toBe("sent");
  });
});

describe("one guard", () => {
  it("two separately loaded copies of the module never work the same campaign", async () => {
    resolveAudienceMock.mockResolvedValue(people(1));
    vi.resetModules();
    const copy = await import("./blast-runner");
    const [a, b] = await pass(Promise.all([processOneBlast("t", "b1", "owner-1"), copy.processOneBlast("t", "b1", "owner-1")]));
    expect(copy.processOneBlast).not.toBe(processOneBlast);
    expect([a.skipped, b.skipped].filter(Boolean)).toHaveLength(1);
    expect(sendMock).toHaveBeenCalledTimes(1);
  });
});

describe("an unsubscribe link that cannot be made", () => {
  it("leaves that row queued, lets the others finish before returning, and sends it once on the next pass", async () => {
    const { sendQueuedEmailBatch } = await vi.importActual<typeof import("./send")>("./send");
    sendMock.mockImplementation(sendQueuedEmailBatch);
    resolveAudienceMock.mockResolvedValue(people(12));
    tokenMock.mockRejectedValueOnce(new Error("fetch failed"));

    await sendNow();
    const whenReturned = providerMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(MIN);
    expect(providerMock).toHaveBeenCalledTimes(whenReturned); // nothing still running
    expect(whenReturned).toBe(11);
    expect(messages().filter((m) => m.status === "queued")).toHaveLength(1);
    expect(blast().status).toBe("sending");

    await timer();
    expect(providerMock).toHaveBeenCalledTimes(12);
    expect(new Set(providerMock.mock.calls.map((c) => c[0].to[0])).size).toBe(12);
    expect(blast()).toMatchObject({ status: "sent", recipients_sent: 12, recipients_failed: 0 });
  });
});

describe("reading the list", () => {
  it("a failed permission read on Send now ends nothing: the timer finishes the list 2 minutes later", async () => {
    resolveAudienceMock.mockResolvedValue(people(3));
    authMock.mockRejectedValueOnce(new Error("fetch failed"));
    await expect(processOneBlast("t", "b1", "owner-1")).rejects.toThrow("fetch failed");
    expect(blast()).toMatchObject({ status: "queued", failure_reason: null });

    await vi.advanceTimersByTimeAsync(MIN);
    await timer();
    expect(authMock).toHaveBeenCalledTimes(1); // still waiting: nothing read again

    await vi.advanceTimersByTimeAsync(MIN);
    await timer();
    expect(blast()).toMatchObject({ status: "sent", recipients_sent: 3 });
  });

  it("cancel works at once while a list is waiting", async () => {
    resolveAudienceMock.mockRejectedValueOnce(new Error("fetch failed"));
    await expect(processOneBlast("t", "b1", "owner-1")).rejects.toThrow("fetch failed");
    blast().status = "cancelled";
    expect(await pass(processOneBlast("t", "b1"))).toMatchObject({ finalStatus: "cancelled" });
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("nothing saved after 10 minutes ends as not sent, in its own words", async () => {
    resolveAudienceMock.mockRejectedValue(new Error("fetch failed"));
    await expect(processOneBlast("t", "b1", "owner-1")).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(10 * MIN);
    await timer();
    expect(blast()).toMatchObject({ status: "failed", failure_reason: "The list could not be saved, so nothing was sent. Please try again." });
  });
});

describe("a spam complaint", () => {
  it("one complained row: the campaign still closes as sent", async () => {
    resolveAudienceMock.mockResolvedValue(people(2));
    sendMock.mockImplementationOnce(async () => {
      messages()[0].status = "sent";
      messages()[1].status = "complained";
      return { sent: 2, failed: 0, suppressed: 0, throttled: 0 };
    });
    await sendNow();
    expect(blast()).toMatchObject({ status: "sent", recipients_sent: 2 });
  });
});
