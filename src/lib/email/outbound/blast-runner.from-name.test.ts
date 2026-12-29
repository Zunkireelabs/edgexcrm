// EDGEX-314: the runner passes a campaign's From name on every send, and a failed send waits for the next run.
import { describe, it, expect, vi, beforeEach } from "vitest";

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
  subject_template: "Hi", body_template: "<p>Hi</p>", from_name_override: "Priya", audience_filter: null, recipients_total: 0, failure_reason: null, ...over,
});
const blast = (id = "b1") => tables.email_blasts.find((b) => b.id === id)!;
const messages = () => tables.email_messages;

beforeEach(() => {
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

const WITH_NAME = { capCaller: "blast", fromName: "Priya" };
const row = (id: string, status: string) => ({ id, tenant_id: "t", source: "blast", source_id: "b1", status });

describe("a campaign's From name", () => {
  it("goes with the queued emails and with the stranded ones at the end", async () => {
    Object.assign(blast(), { status: "sending" });
    tables.email_messages = [row("m1", "queued"), row("m2", "sending")];
    await runEmailBlastQueue();
    expect(sendMock.mock.calls.map((c) => [c[1], c[2]])).toEqual([[["m1"], WITH_NAME], [["m2"], WITH_NAME]]);
  });

  it("goes with the stranded emails of a cancelled campaign", async () => {
    Object.assign(blast(), { status: "cancelled" });
    tables.email_messages = [row("m1", "sending")];
    await processOneBlast("t", "b1");
    expect(sendMock).toHaveBeenCalledWith("t", ["m1"], WITH_NAME);
  });

  it("is not failed when a send throws, and the next run sends it", async () => {
    sendMock.mockRejectedValueOnce(new Error("could not read the sender settings")).mockRejectedValueOnce(new Error("could not read the sender settings"));
    await runEmailBlastQueue();
    expect(blast()).toMatchObject({ status: "sending", failure_reason: null });
    expect(messages().every((m) => m.status === "queued")).toBe(true);
    await runEmailBlastQueue();
    expect(blast().status).toBe("sent");
    expect(notifyMock).not.toHaveBeenCalled();
  });
});
