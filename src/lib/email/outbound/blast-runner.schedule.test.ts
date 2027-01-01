// EDGEX-312: a scheduled campaign goes out once, on time, or says why it did not.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { buildUserAuthContextMock, resolveAudienceMock, sendMock, bulkEnabledMock, notifyMock } = vi.hoisted(() => ({
  buildUserAuthContextMock: vi.fn(),
  resolveAudienceMock: vi.fn(),
  sendMock: vi.fn(),
  bulkEnabledMock: vi.fn(),
  notifyMock: vi.fn<(rows: { userId: string; message: string }[]) => Promise<unknown[]>>(),
}));

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
/** Tables whose single-row reads fail. */
const broken = new Set<string>();

/** A small in-memory PostgREST: filters narrow the rows, update/upsert apply to them. */
function from(table: string) {
  const filters: ((r: Row) => boolean)[] = [];
  let patch: Row | null = null;
  const run = () => {
    const rows = (tables[table] ??= []).filter((r) => filters.every((f) => f(r)));
    if (patch) rows.forEach((r) => Object.assign(r, patch));
    return rows.map((r) => ({ ...r }));
  };
  const q = {
    select: () => q,
    order: () => q,
    eq: (c: string, v: unknown) => (filters.push((r) => c === "tenant_id" || r[c] === v), q),
    neq: (c: string, v: unknown) => (filters.push((r) => r[c] !== v), q),
    in: (c: string, v: unknown[]) => (filters.push((r) => v.includes(r[c])), q),
    lte: (c: string, v: string) => (filters.push((r) => r[c] != null && String(r[c]) <= v), q),
    is: (c: string, v: unknown) => (filters.push((r) => (r[c] ?? null) === v), q),
    limit: (n: number) => Promise.resolve({ data: run().slice(0, n), error: null }),
    range: (a: number, b: number) => Promise.resolve({ data: run().slice(a, b + 1), error: null }),
    update: (p: Row) => ((patch = p), q),
    upsert: (rows: Row[]) => {
      tables[table].push(...rows.map((r, i) => ({ id: `${r.source_id}-${i}`, ...r })));
      return Promise.resolve({ data: null, error: null });
    },
    maybeSingle: () =>
      Promise.resolve(broken.has(table) ? { data: null, error: { message: "connection lost" } } : { data: run()[0] ?? null, error: null }),
    then: (ok: (v: { data: Row[]; error: null }) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve({ data: run(), error: null }).then(ok, bad),
  };
  return q;
}
const db = { from, raw: () => ({ from }) };

vi.mock("@/lib/supabase/scoped", () => ({ scopedClientForTenant: async () => db }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: async () => db }));
vi.mock("@/lib/api/auth", () => ({ buildUserAuthContext: buildUserAuthContextMock, buildUserAuthContextStrict: buildUserAuthContextMock }));
vi.mock("@/lib/email/outbound/audience", () => ({ resolveAudience: resolveAudienceMock }));
vi.mock("@/lib/email/outbound/send", () => ({ sendQueuedEmailBatch: sendMock }));
vi.mock("@/lib/email/outbound/flag", () => ({ isBulkEmailEnabledForTenant: bulkEnabledMock }));
vi.mock("@/lib/notifications", () => ({
  createNotifications: notifyMock,
  getTenantAdminRecipients: async () => ["owner-1", "admin-1"],
  NotificationTypes: { EMAIL_CAMPAIGN_FAILED: "email_campaign.failed" },
}));

import { processOneBlast, runEmailBlastQueue } from "./blast-runner";

const OWNER = { userId: "owner-1", tenantId: "t", role: "owner", industryId: "education_consultancy", positionSlug: null, branchId: null, permissions: { leadScope: "all", pipelineAccess: "all" } };
const person = (id: string) => ({ leadId: id, email: `${id}@example.com`, lead: { id, email: `${id}@example.com`, first_name: "A" } });
const audience = (sendable: string[], suppressed: string[] = []) => ({ ok: true, audience: { matched: sendable.length + suppressed.length, sendable: sendable.map(person), suppressed: suppressed.map(person), excluded: {} } });
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const MIN = 60_000;

const campaign = (id: string, over: Row = {}): Row => ({
  id, tenant_id: "t", name: `Campaign ${id}`, status: "scheduled", scheduled_for: ago(MIN), scheduled_by: "owner-1", started_at: null, deleted_at: null,
  subject_template: "Hi", body_template: "<p>Hi</p>", from_name_override: null, audience_filter: null, recipients_total: 0, failure_reason: null, ...over,
});
const blast = (id = "b1") => tables.email_blasts.find((b) => b.id === id)!;
const messages = () => tables.email_messages;

beforeEach(() => {
  (globalThis as { __edgexEmailBuildWaits?: Map<string, number> }).__edgexEmailBuildWaits?.clear();
  broken.clear();
  tables = { email_blasts: [campaign("b1")], email_messages: [], tenant_email_settings: [], tenants: [{ id: "t", name: "Co" }] };
  buildUserAuthContextMock.mockReset().mockResolvedValue(OWNER);
  resolveAudienceMock.mockReset().mockResolvedValue(audience(["l1", "l2"]));
  bulkEnabledMock.mockReset().mockResolvedValue(true);
  notifyMock.mockReset().mockResolvedValue([]);
  sendMock.mockReset().mockImplementation(async (_t: string, ids: string[]) => {
    messages().filter((m) => ids.includes(m.id as string)).forEach((m) => (m.status = "sent"));
    return { sent: ids.length, failed: 0, suppressed: 0, throttled: 0 };
  });
});

describe("scheduled campaigns", () => {
  it("is left alone until it is due", async () => {
    blast().scheduled_for = new Date(Date.now() + 60 * MIN).toISOString();
    await runEmailBlastQueue();
    expect(blast().status).toBe("scheduled");
    expect(resolveAudienceMock).not.toHaveBeenCalled();
  });

  it("builds the list when due, as the person who scheduled it, and leaves out who unsubscribed since", async () => {
    resolveAudienceMock.mockResolvedValue(audience(["l1", "new"], ["unsubscribed"]));
    await runEmailBlastQueue();
    expect(buildUserAuthContextMock).toHaveBeenCalledWith("owner-1", "t");
    expect(blast().status).toBe("sent");
    expect(messages().filter((m) => m.status === "sent").map((m) => m.lead_id)).toEqual(["l1", "new"]);
    expect(messages().find((m) => m.lead_id === "unsubscribed")?.status).toBe("suppressed");
  });

  it("is claimed once when two runs overlap", async () => {
    await Promise.all([runEmailBlastQueue(), runEmailBlastQueue()]);
    expect(resolveAudienceMock).toHaveBeenCalledTimes(1);
    expect(messages()).toHaveLength(2);
  });

  it("is not sent when it was cancelled just before the claim", async () => {
    const real = tables.email_blasts;
    let reads = 0;
    Object.defineProperty(tables, "email_blasts", {
      // The due scan reads first; the cancel lands before the claim's update.
      get: () => { if (++reads === 2) real[0].status = "draft"; return real; },
    });
    await runEmailBlastQueue();
    expect(real[0].status).toBe("draft");
    expect(resolveAudienceMock).not.toHaveBeenCalled();
    expect(sendMock).not.toHaveBeenCalled();
  });

  it.each([
    ["more than a day late", () => { blast().scheduled_for = ago(25 * 60 * MIN); }, "This missed its scheduled time by more than a day, so it was not sent."],
    ["scheduler removed", () => { buildUserAuthContextMock.mockResolvedValue(null); }, "The person who scheduled it no longer has access."],
    ["scheduler no longer admin", () => { buildUserAuthContextMock.mockResolvedValue({ ...OWNER, role: "counselor" }); }, "The person who scheduled it no longer has access."],
    ["scheduler account deleted", () => { blast().scheduled_by = null; }, "The person who scheduled it no longer has access."],
    ["bulk email off", () => { bulkEnabledMock.mockResolvedValue(false); }, "Bulk email is turned off for your company."],
    ["no matches", () => { resolveAudienceMock.mockResolvedValue(audience([])); }, "No leads matched the filter."],
    ["over the cap", () => { tables.tenant_email_settings = [{ max_recipients_per_blast: 1 }]; }, "This matched 2 people, more than the limit of 1 per campaign."],
  ])("%s: not sent, says why, tells owners and admins once", async (_name, arrange, reason) => {
    arrange();
    await runEmailBlastQueue();
    await runEmailBlastQueue();
    expect(blast()).toMatchObject({ status: "failed", failure_reason: reason });
    expect(sendMock).not.toHaveBeenCalled();
    expect(notifyMock).toHaveBeenCalledTimes(1);
    expect(notifyMock.mock.calls[0][0].map((n) => n.userId)).toEqual(["owner-1", "admin-1"]);
    expect(notifyMock.mock.calls[0][0][0].message).toBe(`"Campaign b1" was not sent. ${reason}`);
  });

  it("resumes after a restart between the claim and the list", async () => {
    Object.assign(blast(), { status: "queued", started_at: ago(10 * MIN), scheduled_for: ago(11 * MIN) });
    await runEmailBlastQueue();
    expect(blast().status).toBe("sent");
  });

  it("is not sent when the server comes back more than a day after an on-time claim", async () => {
    Object.assign(blast(), { status: "queued", scheduled_for: ago(25 * 60 * MIN), started_at: ago(25 * 60 * MIN - 1000) });
    await runEmailBlastQueue();
    await runEmailBlastQueue();
    expect(blast()).toMatchObject({ status: "failed", failure_reason: "This missed its scheduled time by more than a day, so it was not sent." });
    expect(sendMock).not.toHaveBeenCalled();
    expect(notifyMock).toHaveBeenCalledTimes(1);
  });

  it("gives up on a list that keeps throwing once it is a day late", async () => {
    resolveAudienceMock.mockRejectedValue(new Error("boom"));
    await runEmailBlastQueue();
    await runEmailBlastQueue();
    expect(blast().status).toBe("queued");
    blast().scheduled_for = ago(25 * 60 * MIN);
    await runEmailBlastQueue();
    expect(blast()).toMatchObject({ status: "failed", failure_reason: "This missed its scheduled time by more than a day, so it was not sent." });
    expect(notifyMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the bulk email setting", bulkEnabledMock],
    ["the scheduler's access", buildUserAuthContextMock],
  ])("keeps waiting when %s cannot be read, then sends", async (_name, read) => {
    // The pass that claims it also scans it, so the first pass reads twice.
    read.mockRejectedValueOnce(new Error("could not read")).mockRejectedValueOnce(new Error("could not read"));
    await runEmailBlastQueue();
    expect(blast()).toMatchObject({ status: "queued", failure_reason: null });
    expect(notifyMock).not.toHaveBeenCalled();
    await runEmailBlastQueue();
    expect(blast().status).toBe("sent");
  });

  const DESIGN = { design: "clean", eyebrow: "", heading: "Hi", body_html: "<p>{{company}} news</p>", cta_label: "", cta_url: "", signoff: "Best," };

  afterEach(() => vi.useRealTimers());

  it.each([["a ready-made design", DESIGN], ["own HTML", null]])("waits when the company cannot be read (%s), then sends under its name", async (_n, design) => {
    Object.assign(blast(), { design, body_template: "<p>From {{tenant_name}}</p>" });
    broken.add("tenants");
    await runEmailBlastQueue();
    expect(blast()).toMatchObject({ status: "queued", failure_reason: null });
    expect(messages()).toHaveLength(0);
    expect(notifyMock).not.toHaveBeenCalled();
    broken.clear();
    vi.setSystemTime(Date.now() + 2 * MIN);
    await runEmailBlastQueue();
    expect(blast().status).toBe("sent");
    // No tenant_email_settings row at all: not an error.
    expect(messages()[0].body_html).toContain("Co");
    expect(messages()[0].body_html).not.toContain("EdgeX");
  });

  it("a send-now campaign waits too when the company cannot be read", async () => {
    Object.assign(blast(), { status: "queued", scheduled_for: null, started_at: ago(0), design: DESIGN });
    broken.add("tenants");
    await expect(processOneBlast("t", "b1", "owner-1")).rejects.toThrow("could not read the company");
    expect(blast()).toMatchObject({ status: "queued", failure_reason: null });
    expect(messages()).toHaveLength(0);
    expect(sendMock).not.toHaveBeenCalled();
  });

  it("one campaign failing does not stop the next", async () => {
    tables.email_blasts.push(campaign("b2"));
    resolveAudienceMock.mockRejectedValueOnce(new Error("boom")).mockResolvedValue(audience(["l1"]));
    await runEmailBlastQueue();
    expect(blast("b2").status).toBe("sent");
  });

  it("a send-now campaign that fails records why but notifies nobody", async () => {
    Object.assign(blast(), { status: "queued", scheduled_for: null, started_at: ago(10 * MIN) });
    await runEmailBlastQueue();
    expect(blast()).toMatchObject({ status: "failed", failure_reason: "The list could not be saved, so nothing was sent. Please try again." });
    expect(notifyMock).not.toHaveBeenCalled();
  });
});
