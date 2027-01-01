// EDGEX-329: one problem never stops the others, and nobody gets the same campaign twice.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { resolveAudienceMock, sendMock, authMock } = vi.hoisted(() => ({ resolveAudienceMock: vi.fn(), sendMock: vi.fn(), authMock: vi.fn() }));

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let down = false;
/** Returns an error message for a recipient write that should fail. */
let failWrite: (rows: Row[]) => boolean;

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
      if (down || failWrite(rows)) return Promise.resolve({ data: null, error: { message: "write failed" } });
      for (const row of rows) {
        if (!tables[table].some((r) => r.lead_id === row.lead_id)) tables[table].push({ id: `m-${row.lead_id}`, ...row });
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
  down = false;
  failWrite = () => false;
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
  it("3,050 people, group 3 fails once: all are saved and sent", async () => {
    let failed = false;
    failWrite = (rows) => !failed && inThirdGroup(rows) && (failed = true);
    await sendNow();
    expect(messages()).toHaveLength(3050);
    expect(blast()).toMatchObject({ status: "sent", recipients_total: 3050, recipients_sent: 3050 });
  });

  it("one bad person: everyone else is saved, that one is left out with a reason", async () => {
    failWrite = (rows) => rows.some((r) => r.lead_id === "l250" && r.status === "queued");
    await sendNow();
    expect(messages().filter((m) => m.status === "sent")).toHaveLength(3049);
    expect(messages().find((m) => m.lead_id === "l250")).toMatchObject({ status: "failed", body_html: "", error_message: "We could not add this person to the campaign." });
    expect(blast()).toMatchObject({ status: "partially_failed", recipients_failed: 1 });
  });

  it("database down in the middle: nothing is sent, then the timer finishes the list without doubles", async () => {
    failWrite = (rows) => inThirdGroup(rows) && (down = true);
    await sendNow();
    expect(sendMock).not.toHaveBeenCalled();
    expect(messages()).toHaveLength(200);

    down = false;
    failWrite = () => false;
    await timer();
    expect(messages()).toHaveLength(3050);
    expect(new Set(messages().map((m) => m.to_email)).size).toBe(3050);
    expect(blast()).toMatchObject({ status: "sent", recipients_total: 3050, scheduled_for: null });
  });

  it("an unfinished list is not sent before 10 minutes, and is after, saying how many are missing", async () => {
    failWrite = (rows) => inThirdGroup(rows) && (down = true);
    await sendNow();
    down = false;
    failWrite = () => true; // still cannot save the rest
    await vi.advanceTimersByTimeAsync(2 * MIN);
    await timer();
    expect(sendMock).not.toHaveBeenCalled();
    expect(blast().status).toBe("queued");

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
