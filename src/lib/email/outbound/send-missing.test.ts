// EDGEX-330 "Send to missing people": nobody gets the same email twice, and a second send never ends as "Not sent".
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { NextRequest } from "next/server";

const { authMock, audienceMock, sendMock, afterTasks } = vi.hoisted(() => ({
  authMock: vi.fn(),
  audienceMock: vi.fn(),
  sendMock: vi.fn(),
  afterTasks: [] as (() => unknown)[],
}));

type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
let down = false;
let failStatusRead = false;
let beforeStatusWrite: (() => void) | null = null;
let failWrite: (rows: Row[]) => { code?: string; message: string } | null;

function from(table: string) {
  const filters: ((r: Row) => boolean)[] = [];
  let patch: Row | null = null;
  let columns = "";
  const run = () => {
    if (failStatusRead && table === "email_blasts" && columns === "status" && !patch) return { data: null, error: { message: "TypeError: fetch failed" } };
    if (patch?.completed_at && patch.status && patch.status !== "cancelled") {
      const hook = beforeStatusWrite;
      beforeStatusWrite = null;
      hook?.();
    }
    if (down) return { data: null, error: { message: "TypeError: fetch failed" } };
    const hit = (tables[table] ??= []).filter((r) => filters.every((f) => f(r)));
    if (patch) hit.forEach((r) => Object.assign(r, patch));
    return { data: hit.map((r) => ({ ...r })), error: null };
  };
  const page = (a: number, b?: number) => {
    const r = run();
    return Promise.resolve({ ...r, data: r.data?.slice(a, b) ?? null });
  };
  const add = (f: (r: Row) => boolean) => (filters.push(f), q);
  const q = {
    select: (c?: string) => ((columns = c ?? ""), q),
    order: () => q,
    eq: (c: string, v: unknown) => add((r) => c === "tenant_id" || r[c] === v),
    neq: (c: string, v: unknown) => add((r) => r[c] !== v),
    in: (c: string, v: unknown[]) => add((r) => v.includes(r[c])),
    lt: (c: string, v: string) => add((r) => r[c] != null && String(r[c]) < v),
    lte: (c: string, v: string) => add((r) => r[c] != null && String(r[c]) <= v),
    gte: (c: string, v: string) => add((r) => r[c] != null && String(r[c]) >= v),
    is: (c: string, v: unknown) => add((r) => (r[c] ?? null) === v),
    limit: (n: number) => page(0, n),
    range: (a: number, b: number) => page(a, b + 1),
    update: (p: Row) => ((patch = p), q),
    upsert: (rows: Row[]) => {
      const error = down ? { message: "TypeError: fetch failed" } : failWrite(rows);
      if (error) return Promise.resolve({ data: null, error });
      for (const row of rows) {
        if (!tables[table].some((r) => r.source_id === row.source_id && r.lead_id === row.lead_id)) {
          tables[table].push({ id: `${row.source_id}-${row.lead_id}`, created_at: new Date().toISOString(), ...row });
        }
      }
      return Promise.resolve({ data: null, error: null });
    },
    maybeSingle: () => {
      const r = run();
      return Promise.resolve({ ...r, data: r.data?.[0] ?? null });
    },
    single: () => q.maybeSingle(),
    then: (ok: (v: unknown) => unknown, bad?: (e: unknown) => unknown) => Promise.resolve(run()).then(ok, bad),
  };
  return q;
}
const db = { from, raw: () => ({ from }) };

vi.mock("next/server", async (original) => ({ ...(await original<object>()), after: (task: () => unknown) => afterTasks.push(task) }));
vi.mock("@/lib/supabase/scoped", () => ({ scopedClientForTenant: async () => db, scopedClient: async () => db }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => db, createServiceClient: async () => db }));
vi.mock("@/lib/api/auth", () => ({
  authenticateRequest: authMock,
  requireAdmin: (a: { role: string }) => a.role === "owner" || a.role === "admin",
  buildUserAuthContextStrict: authMock,
}));
vi.mock("@/lib/email/outbound/flag", () => ({ isBulkEmailEnabledForTenant: async () => true }));
vi.mock("@/lib/email/outbound/audience", () => ({ resolveAudience: audienceMock }));
vi.mock("@/lib/email/outbound/send", () => ({ sendQueuedEmailBatch: sendMock }));
vi.mock("@/lib/email/outbound/cap", () => ({ getDailyCapStatus: async () => ({ dailyCap: 10_000, sentToday: 0, remaining: 10_000 }) }));

import { GET, POST } from "@/app/(main)/api/v1/email-blasts/[id]/send-missing/route";
import { POST as CANCEL } from "@/app/(main)/api/v1/email-blasts/[id]/cancel/route";
import { finalizeEmailBlast, processOneBlast, runEmailBlastQueue } from "./blast-runner";

const OWNER = { userId: "owner-1", tenantId: "t", role: "owner", industryId: "education_consultancy", positionSlug: null, branchId: null, permissions: { leadScope: "all", pipelineAccess: "all" } };
const email = (i: number) => `p${i}@example.com`;
const person = (i: number) => ({ leadId: `l${i}`, email: email(i), lead: { id: `l${i}`, email: email(i), first_name: "A" } });
const range = (a: number, b: number) => Array.from({ length: b - a }, (_, i) => a + i);
const audience = (sendable: number[], suppressed: number[] = []) => ({ ok: true, audience: { matched: sendable.length, sendable: sendable.map(person), suppressed: suppressed.map(person), excluded: { noEmail: 0, malformed: 0, suppressed: suppressed.length, duplicateEmail: 0 } } });

const MIN = 60_000;
const DAY = 86_400_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const campaign = (id: string, over: Row = {}): Row => ({
  id, tenant_id: "t", name: `Campaign ${id}`, status: "sent", recipients_total: 2, recipients_sent: 2, recipients_failed: 0, recipients_suppressed: 0,
  scheduled_for: null, scheduled_by: null, started_at: ago(2 * DAY), completed_at: ago(2 * DAY), deleted_at: null, failure_reason: null,
  subject_template: "Open day", body_template: "<p>Hi</p>", design: null, from_name_override: null, audience_filter: null, ...over,
});
const row = (i: number, status = "sent", over: Row = {}): Row => ({
  id: `b1-l${i}`, source: "blast", source_id: "b1", lead_id: `l${i}`, to_email: email(i), status, created_at: ago(2 * DAY),
  sending_started_at: status === "queued" ? null : ago(2 * DAY), ...over,
});

const blast = () => tables.email_blasts[0];
const rows = (source = "b1") => tables.email_messages.filter((m) => m.source_id === source);
const of = (i: number) => rows().find((m) => m.lead_id === `l${i}`)!;
const params = { params: Promise.resolve({ id: "b1" }) };
const count = async () => (await (await GET(new NextRequest("http://x/"), params)).json()).data;
const post = (expected: number) => POST(new NextRequest("http://x/", { method: "POST", body: JSON.stringify({ expected }) }), params);
async function pass<T>(run: Promise<T>): Promise<T> {
  await vi.runAllTimersAsync();
  return run;
}
/** Runs what the POST handed over. */
const handover = () => pass(Promise.all(afterTasks.splice(0).map((task) => task())));
const timer = () => pass(runEmailBlastQueue());
/** Everyone sent to in this test, by address. */
let mailed: string[];

beforeEach(() => {
  vi.useFakeTimers();
  (globalThis as { __edgexEmailBuildWaits?: Map<string, number> }).__edgexEmailBuildWaits?.clear();
  down = false;
  failStatusRead = false;
  beforeStatusWrite = null;
  failWrite = () => null;
  afterTasks.length = 0;
  mailed = [];
  tables = { email_blasts: [campaign("b1")], email_messages: [row(0), row(1)], tenant_email_settings: [{ max_recipients_per_blast: 5000 }], tenants: [{ id: "t", name: "Co" }] };
  authMock.mockReset().mockResolvedValue(OWNER);
  audienceMock.mockReset().mockResolvedValue(audience(range(0, 5)));
  sendMock.mockReset().mockImplementation(async (_t: string, ids: string[]) => {
    const wanted = new Set(ids);
    for (const m of tables.email_messages.filter((m) => wanted.has(m.id as string) && m.status === "queued")) {
      m.status = "sent";
      mailed.push(m.to_email as string);
    }
    return { sent: ids.length, failed: 0, suppressed: 0, throttled: 0 };
  });
});
afterEach(() => vi.useRealTimers());

describe("who gets it", () => {
  it("3,909 match and 200 are on the list: counts 3,709, and everyone ends with one row", async () => {
    tables.email_messages = range(0, 200).map((i) => row(i));
    audienceMock.mockResolvedValue(audience(range(0, 3909)));
    expect(await count()).toMatchObject({ willGet: 3709, leftOut: { onList: 200, sameSubject: 0, maybeSent: 0 } });

    expect((await post(3709)).status).toBe(200);
    await handover();
    expect(new Set(mailed).size).toBe(3709);
    expect(mailed).toHaveLength(3709);
    expect(rows()).toHaveLength(3909);
    expect(new Set(rows().map((m) => m.lead_id)).size).toBe(3909);
    expect(blast()).toMatchObject({ status: "sent", recipients_total: 3909, recipients_sent: 3909, failure_reason: null, scheduled_by: "owner-1" });
  });

  const elsewhere = () => {
    tables.email_blasts.push(
      campaign("same", { subject_template: " Open day ", started_at: ago(DAY), name: "October" }),
      campaign("other", { subject_template: "Another", started_at: ago(DAY) }),
      campaign("old", { started_at: ago(31 * DAY) }),
    );
    const there = (source_id: string, i: number, status: string) => row(i, status, { id: `${source_id}-${i}`, source_id });
    tables.email_messages.push(there("same", 2, "sent"), there("same", 3, "failed"), there("other", 3, "sent"), there("old", 4, "sent"));
  };

  it("leaves out who got this subject elsewhere; not a failed one, another subject, or 31 days ago", async () => {
    elsewhere();
    expect(await count()).toMatchObject({ willGet: 2, leftOut: { onList: 2, sameSubject: 1, sameSubjectCampaigns: ["October"] } });
    await post(2);
    await handover();
    expect(mailed).toEqual([email(3), email(4)]);
  });

  it("a first send ignores that rule", async () => {
    elsewhere();
    Object.assign(blast(), { status: "queued", recipients_total: 0, completed_at: null, scheduled_by: "owner-1", started_at: ago(0) });
    tables.email_messages = tables.email_messages.filter((m) => m.source_id !== "b1");
    await pass(processOneBlast("t", "b1", "owner-1"));
    expect(mailed).toHaveLength(5);
  });
});

describe("the button's route", () => {
  it("of two clicks at once only one runs", async () => {
    const [a, b] = await Promise.all([post(3), post(3)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    await handover();
    expect(mailed).toHaveLength(3);
  });

  it("more people than were shown: 409 and nothing changes", async () => {
    const before = structuredClone(tables);
    const res = await post(2);
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toBe("The number changed. Check it and try again.");
    expect(tables).toEqual(before);
  });

  it("nobody missing, or over the limit: 409 and nothing changes", async () => {
    const before = structuredClone(blast());
    audienceMock.mockResolvedValue(audience(range(0, 2)));
    expect((await post(0)).status).toBe(409);
    audienceMock.mockResolvedValue(audience(range(0, 5)));
    tables.tenant_email_settings = [{ max_recipients_per_blast: 4 }];
    expect((await post(3)).status).toBe(409);
    expect(blast()).toEqual(before);
  });

  it.each([["draft", 0], ["scheduled", 0], ["sending", 2], ["cancelled", 2], ["failed", 0]])("%s with total %i is refused", async (status, recipients_total) => {
    Object.assign(blast(), { status, recipients_total });
    expect((await post(3)).status).toBe(409);
  });

  it("a counselor is refused", async () => {
    authMock.mockResolvedValue({ ...OWNER, role: "counselor" });
    expect((await post(3)).status).toBe(403);
  });

  it("an unreadable list of other campaigns stops the count", async () => {
    down = true;
    expect((await post(3)).status).toBe(503);
  });
});

describe("a second send that cannot go on", () => {
  const untouched = () => {
    expect(rows().filter((m) => m.status === "sent")).toHaveLength(2);
    expect(blast()).toMatchObject({ status: "sent", recipients_total: 2, recipients_sent: 2 });
    expect(mailed).toEqual([]);
  };

  it.each([
    ["the filter is no longer valid", () => audienceMock.mockResolvedValue({ ok: false, errors: {} }), "The filter is no longer valid. Check it and try again."],
    ["the sender lost access", () => authMock.mockResolvedValue(null), "The sender no longer has access to all leads."],
    ["the limit is now too low", () => (tables.tenant_email_settings = [{ max_recipients_per_blast: 3 }]), "This matched 5 people, more than the limit of 3 per campaign."],
    ["nobody is left", () => audienceMock.mockResolvedValue(audience(range(0, 2))), "Nobody was added: everyone who matches is already on the list or got this subject recently."],
  ])("%s: the old list stays and the campaign says why", async (_name, arrange, reason) => {
    await post(3);
    arrange();
    await handover();
    untouched();
    expect(blast().failure_reason).toBe(reason);
  });

  it("refused rows: waits 10 minutes from the start, not from the old rows, then closes with the count", async () => {
    // 201 or more, so that group after group is refused and the run stops to try again.
    audienceMock.mockResolvedValue(audience(range(0, 303)));
    failWrite = () => ({ code: "23514", message: "violates check constraint" });
    await post(301);
    await handover();
    expect(blast().status).toBe("queued");

    await vi.advanceTimersByTimeAsync(10 * MIN);
    await timer();
    untouched();
    expect(blast().failure_reason).toBe("301 people were not added to this campaign, because saving the list did not finish.");
  });

  it("a few refused rows: closes, and says how many were not added", async () => {
    failWrite = () => ({ code: "23514", message: "violates check constraint" });
    await post(3);
    await handover();
    untouched();
    expect(blast().failure_reason).toBe("3 people were not added to this campaign, because saving the list did not finish.");
  });

  it("a database break in the middle: the next pass finishes it, with no double rows", async () => {
    audienceMock.mockResolvedValue(audience(range(0, 250)));
    let writes = 0;
    failWrite = () => (++writes > 1 && writes < 20 ? { message: "TypeError: fetch failed" } : null);
    await post(248);
    await handover();
    expect(blast()).toMatchObject({ status: "queued", failure_reason: null });
    expect(mailed).toEqual([]);

    await vi.advanceTimersByTimeAsync(30 * MIN);
    writes = 100;
    await timer();
    expect(rows()).toHaveLength(250);
    expect(new Set(mailed).size).toBe(248);
    expect(mailed).toHaveLength(248);
    expect(blast().status).toBe("sent");
  });

  it("cancelled while the list is building: the totals are kept", async () => {
    await post(3);
    await CANCEL(new NextRequest("http://x/", { method: "POST" }), params);
    expect(blast()).toMatchObject({ status: "cancelled", recipients_total: 2, recipients_sent: 2 });
  });
});

describe("rows the old send left behind", () => {
  // 0 sent, 1 'sending', 2 queued and still fine, 3 queued but unsubscribed, 4 queued and got it elsewhere; 5 is new.
  beforeEach(() => {
    Object.assign(blast(), { status: "partially_failed", recipients_total: 5 });
    tables.email_messages = [row(0), row(1, "sending"), row(2, "queued"), row(3, "queued"), row(4, "queued")];
    tables.email_blasts.push(campaign("same", { started_at: ago(DAY), name: "October" }));
    tables.email_messages.push(row(4, "sent", { id: "same-4", source_id: "same" }));
    audienceMock.mockResolvedValue(audience([0, 1, 2, 4, 5], [3]));
  });

  const settled = () => {
    expect(mailed.sort()).toEqual([email(2), email(5)]);
    expect(of(1)).toMatchObject({ status: "failed", error_message: "This may already have been sent, so it was not sent again." });
    expect(of(3)).toMatchObject({ status: "cancelled", error_message: "Not sent: they no longer match this campaign or have unsubscribed." });
    expect(of(4)).toMatchObject({ status: "cancelled", error_message: "Not sent: they got this subject in another campaign in the last 30 days." });
    expect(blast()).toMatchObject({ status: "partially_failed", recipients_total: 6 });
  };

  it("the number shown is the number emailed, and each leftover says what happened", async () => {
    expect(await count()).toMatchObject({ willGet: 2, leftOut: { onList: 1, maybeSent: 1, sameSubject: 1, suppressed: 1 } });
    await post(2);
    await handover();
    settled();
  });

  it("only a queued leftover is not 'nobody missing'", async () => {
    audienceMock.mockResolvedValue(audience([0, 2]));
    expect((await count()).willGet).toBe(1);
    await post(1);
    await handover();
    expect(mailed).toEqual([email(2)]);
  });

  it("a break right after the 'sending' rows are set aside: the next pass does the same", async () => {
    await post(2);
    audienceMock.mockRejectedValueOnce(new Error("fetch failed"));
    await expect(handover()).rejects.toThrow().catch(() => {});
    afterTasks.length = 0;
    expect(of(1).status).toBe("failed");
    expect(mailed).toEqual([]);

    await vi.advanceTimersByTimeAsync(2 * MIN);
    await timer();
    settled();
  });

  it("two clicks: one run, no address twice", async () => {
    const [a, b] = await Promise.all([post(2), post(2)]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    await handover();
    settled();
  });

  it("when the campaign cannot be checked again, the queued leftovers do not go out", async () => {
    await post(2);
    audienceMock.mockResolvedValue({ ok: false, errors: {} });
    await handover();
    expect(mailed).toEqual([]);
    expect(rows().map((m) => m.status)).toEqual(["sent", "failed", "cancelled", "cancelled", "cancelled"]);
    expect(blast().recipients_total).toBe(5);
  });
});

describe("two campaigns with the same subject", () => {
  const second = { params: Promise.resolve({ id: "b2" }) };
  const post2 = (expected: number) => POST(new NextRequest("http://x/", { method: "POST", body: JSON.stringify({ expected }) }), second);
  const everyAddress = () => {
    expect(new Set(mailed).size).toBe(mailed.length);
    const emails = tables.email_messages.map((m) => m.to_email);
    expect(new Set(emails).size).toBe(emails.length);
  };
  // Both POSTed already; b1 clicked first, its list is not built yet.
  beforeEach(() => {
    const building = (id: string, started_at: string) => campaign(id, { status: "queued", recipients_total: 0, started_at, scheduled_by: "owner-1" });
    tables.email_blasts = [building("b1", ago(MIN)), building("b2", ago(0))];
    // Each has the one person its first send reached.
    tables.email_messages = [row(100), row(101, "sent", { id: "b2-l101", source_id: "b2" })];
  });

  it("the route refuses while the other one is making its list", async () => {
    Object.assign(tables.email_blasts[1], { status: "sent", recipients_total: 1 });
    const res = await post2(5);
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toBe("Another campaign with this subject is still making its list. Try again in a few minutes.");
    expect((await GET(new NextRequest("http://x/"), second)).status).toBe(409);
  });

  it("the later one adds nobody until the earlier one is done, then only who is left", async () => {
    await pass(processOneBlast("t", "b2", "owner-1"));
    expect(tables.email_messages).toHaveLength(2);
    expect(tables.email_blasts[1].status).toBe("queued");

    audienceMock.mockResolvedValueOnce(audience(range(0, 3)));
    await pass(processOneBlast("t", "b1", "owner-1"));
    await vi.advanceTimersByTimeAsync(2 * MIN);
    await timer();
    expect(rows("b2").map((m) => m.to_email)).toEqual([email(101), email(3), email(4)]);
    expect(mailed).toHaveLength(5);
    everyAddress();
  });

  it("started at the same moment: one goes first, nobody waits forever", async () => {
    tables.email_blasts[1].started_at = tables.email_blasts[0].started_at;
    await pass(processOneBlast("t", "b2", "owner-1"));
    await pass(processOneBlast("t", "b1", "owner-1"));
    await vi.advanceTimersByTimeAsync(2 * MIN);
    await timer();
    expect(tables.email_blasts.map((b) => b.status)).toEqual(["sent", "sent"]);
    expect(mailed).toHaveLength(5);
    everyAddress();
  });
});

describe("a cancel is never undone", () => {
  it("the status cannot be read: finalize throws and writes nothing", async () => {
    blast().status = "cancelled";
    failStatusRead = true;
    await expect(finalizeEmailBlast("t", "b1")).rejects.toThrow("could not read the campaign status");
    expect(blast().status).toBe("cancelled");
  });

  it("no campaign row: finalize throws instead of calling itself forever", async () => {
    tables.email_blasts = [];
    await expect(finalizeEmailBlast("t", "b1")).rejects.toThrow("campaign not found");
  });

  it("a cancel between the read and the write stays", async () => {
    blast().status = "sending";
    beforeStatusWrite = () => (blast().status = "cancelled");
    expect((await finalizeEmailBlast("t", "b1")).finalStatus).toBe("cancelled");
    expect(blast()).toMatchObject({ status: "cancelled", recipients_total: 2 });
  });
});
