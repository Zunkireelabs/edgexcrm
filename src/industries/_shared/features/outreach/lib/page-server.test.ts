import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { fakeTables } from "@/lib/sms/test-fake-db";
import { GET as draftsGET } from "@/app/(main)/api/v1/outreach/drafts/route";
import { GET as summaryGET } from "@/app/(main)/api/v1/outreach/summary/route";
import { GET as peopleGET } from "@/app/(main)/api/v1/outreach/enrollments/route";
import { GET as statsGET } from "@/app/(main)/api/v1/outreach/sequences/stats/route";
import { parseBulkDraftBody, resolveEligibleDrafts } from "./bulk-drafts";

// The server half of the Outreach page: the two message groups, the numbers, the people list and the plan numbers.

const state = vi.hoisted(() => ({
  auth: {} as Record<string, unknown>,
  fake: null as unknown as { db: unknown; failing: Set<string> },
  sends: true,
}));
vi.mock("@/lib/api/auth", () => ({ authenticateRequest: async () => state.auth, requireAdmin: () => true }));
vi.mock("@/lib/api/permissions", () => ({ shouldRestrictToSelf: () => false }));
vi.mock("@/lib/supabase/scoped", () => ({
  scopedClient: async () => ({ ...(state.fake.db as object), raw: () => state.fake.db }),
}));
vi.mock("@/industries/_loader", () => ({ getFeatureAccess: () => true }));
vi.mock("@/lib/email/outbound/flag", () => ({ isBulkEmailEnabledForTenant: async () => state.sends }));
vi.mock("@/lib/sms/flag", () => ({ isSmsEnabledForTenant: async () => state.sends }));
vi.mock("./engine", () => ({ enrollLead: vi.fn(), EnrollmentConflictError: class extends Error {} }));

// 10:00 in Kathmandu (UTC+5:45); the company's today began at 18:15 UTC yesterday.
const NOW = new Date("2026-03-10T04:15:00Z");
const DAY_START = "2026-03-09T18:15:00.000Z";
const BEFORE = "2026-03-09T18:00:00Z";
const AFTER = "2026-03-09T18:30:00Z";
const LATER = "2026-03-11T04:00:00Z";
const THIS_EVENING = "2026-03-10T12:00:00Z";

const draft = (id: string, plan: string, over: Record<string, unknown> = {}) => ({
  id,
  status: "pending",
  channel: "email",
  assigned_to: "me",
  due_at: AFTER,
  scheduled_send_at: null,
  scheduled_error: null,
  subject: "Hello",
  "leads.deleted_at": null,
  leads: { email: "a@example.com" },
  "sequence_enrollments.status": "active",
  "sequence_enrollments.sequence_id": plan,
  ...over,
});

const person = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  sequence_id: "manual",
  channel: "email",
  assigned_to: "me",
  status: "active",
  stop_reason: null,
  started_at: "2026-03-01T00:00:00Z",
  "leads.deleted_at": null,
  "leads.first_name": "Asha",
  "leads.last_name": "Rai",
  ...over,
});

const DRAFTS = [
  draft("late", "manual", { due_at: BEFORE }),
  draft("today", "manual"),
  draft("someone-else", "manual", { assigned_to: "them" }),
  draft("deleted-lead", "manual", { "leads.deleted_at": AFTER }),
  draft("next-week", "manual", { due_at: LATER }),
  draft("planned", "manual", { due_at: BEFORE, scheduled_send_at: LATER }),
  // due days ago, but somebody chose this evening: neither late nor waiting for a person
  draft("planned-today", "manual", { due_at: "2026-03-05T04:00:00Z", scheduled_send_at: THIS_EVENING }),
  draft("auto", "auto"),
  draft("auto-failed", "auto", { due_at: LATER, scheduled_error: "no address" }),
  // a planned send that failed (the time is cleared) on a message due later: in neither of today's groups
  draft("planned-failed", "manual", { due_at: LATER, scheduled_error: "no address" }),
];

const PEOPLE = [
  person("running", { started_at: "2026-03-02T00:00:00Z" }),
  person("paused", { status: "paused" }),
  person("paused-reply", { status: "paused", stop_reason: "replied" }),
  person("ended-reply", { status: "unenrolled", stop_reason: "replied" }),
  person("finished", { status: "completed", "leads.first_name": "Bina", "leads.last_name": "50% Off" }),
  person("removed", { status: "unenrolled" }),
  person("theirs", { assigned_to: "them" }),
  person("gone", { "leads.deleted_at": AFTER }),
];

function seed(drafts = DRAFTS, people = PEOPLE) {
  state.fake = fakeTables({
    sequence_step_drafts: drafts.map((d) => ({ ...d })),
    sequence_enrollments: people.map((p) => ({ ...p })),
    email_sequences: [
      { id: "auto", auto_send: true, status: "active", channel: "email" },
      { id: "manual", auto_send: false, status: "active", channel: "email" },
    ],
    tenants: [{ id: "t1", timezone: "Asia/Kathmandu" }],
  });
}

const get = async (route: (r: NextRequest) => Promise<Response>, query: string) => {
  const res = await route(new NextRequest(`http://x/api${query}`));
  return { status: res.status, body: await res.json() };
};
const ids = (body: { data: { id: string }[] }) => body.data.map((r) => r.id).sort();
const list = async (needs: string, more = "") => (await get(draftsGET, `?due=today&channel=email&page=1&needs=${needs}${more}`)).body;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  state.auth = { userId: "me", role: "admin", tenantId: "t1", industryId: "education_consultancy", permissions: {} };
  state.sends = true;
  seed();
});

describe("needs: the two groups of the list", () => {
  it("never overlap and together are today's list", async () => {
    const you = ids(await list("you"));
    const edgex = ids(await list("edgex"));
    expect(you).toEqual(["late", "someone-else", "today"]);
    // planned for tomorrow ("planned") is not today's; this evening's is
    expect(edgex).toEqual(["auto", "planned-today"]);
  });

  it("lists every send that did not go out, whatever its date", async () => {
    expect(ids(await list("failed"))).toEqual(["auto-failed", "planned-failed"]);
  });

  it("when EdgeX may not send, everything waits for a person", async () => {
    state.sends = false;
    expect(ids(await list("you"))).toEqual(["auto", "late", "planned", "planned-today", "someone-else", "today"]);
    expect(ids(await list("edgex"))).toEqual([]);
  });

  it("pages across the queries a group is made of", async () => {
    const first = await list("edgex", "&pageSize=1");
    const second = (await get(draftsGET, "?due=today&channel=email&needs=edgex&pageSize=1&page=2")).body;
    expect(first.meta.total).toBe(2);
    expect([...ids(first), ...ids(second)].sort()).toEqual(["auto", "planned-today"]);
  });

  it("is refused without a channel", async () => {
    expect((await get(draftsGET, "?page=1&needs=you")).status).toBe(422);
    const body = { action: "skip", selection: { mode: "all", needs: "you" } };
    expect(parseBulkDraftBody(body).ok).toBe(false);
  });

  it("select all acts on the same group as the list", async () => {
    for (const needs of ["you", "edgex", "failed"] as const) {
      const parsed = parseBulkDraftBody({ action: "skip", selection: { mode: "all", due: "today", channel: "email", needs } });
      if (!parsed.ok) throw new Error("refused");
      const db = { ...(state.fake.db as object), raw: () => state.fake.db } as never;
      const found = await resolveEligibleDrafts(db, state.auth as never, parsed.value.selection, { forSending: false, limit: 100 });
      expect(found.eligible.map((d) => d.id).sort()).toEqual(ids(await list(needs)));
      expect(found.matched).toBe(found.eligible.length);
    }
  });
});

describe("summary", () => {
  const summary = async () => (await get(summaryGET, "?channel=email")).body.data;

  it("splits late from today at the company's midnight, dates a planned message by its planned time, counts every failed send", async () => {
    expect(DAY_START > BEFORE && DAY_START < AFTER).toBe(true);
    expect(await summary()).toMatchObject({ toSend: 3, late: 1, edgexDue: 2, edgexLate: 0, failed: 2, replied: 2 });
    expect((await summary()).people).toEqual({ all: 7, active: 2, replied: 2, paused: 1, finished: 1 });
  });

  it("gives someone who sees only their own leads their own numbers", async () => {
    state.auth = { ...state.auth, role: "counselor" };
    expect(await summary()).toMatchObject({ toSend: 2, late: 1, people: { all: 6, active: 1 } });
  });

  it("counts past 1,000", async () => {
    seed(Array.from({ length: 1205 }, (_, i) => draft(`d${i}`, "manual")));
    expect((await summary()).toSend).toBe(1205);
  });

  it("fails as a whole when one read fails", async () => {
    state.fake.failing.add("sequence_enrollments:read");
    expect((await get(summaryGET, "?channel=email")).status).toBe(500);
  });
});

describe("people", () => {
  const people = async (query: string) => (await get(peopleGET, `?channel=email&page=1${query}`)).body;

  it("filters by view; paused needs no stop reason; removed only under All", async () => {
    expect(ids(await people("&view=active"))).toEqual(["running", "theirs"]);
    expect(ids(await people("&view=replied"))).toEqual(["ended-reply", "paused-reply"]);
    expect(ids(await people("&view=paused"))).toEqual(["paused"]);
    expect(ids(await people("&view=finished"))).toEqual(["finished"]);
    expect(ids(await people("&view=all"))).toContain("removed");
    expect(ids(await people("&view=all"))).not.toContain("gone");
  });

  it("searches a full name, and takes % and _ as letters", async () => {
    expect(ids(await people("&q=rai%20bina"))).toEqual([]);
    expect(ids(await people("&q=bina%2050%25"))).toEqual(["finished"]);
    expect(ids(await people("&q=_sha"))).toEqual([]);
  });

  it("gives 20 at a time, newest first, and an empty page past the end", async () => {
    seed(DRAFTS, Array.from({ length: 25 }, (_, i) => person(`p${String(i).padStart(2, "0")}`)));
    expect((await people("")).meta.total).toBe(25);
    expect((await get(peopleGET, "?page=2")).body.data).toHaveLength(5);
    expect((await get(peopleGET, "?page=9")).body.data).toEqual([]);
  });

  it("keeps a counselor to their own", async () => {
    state.auth = { ...state.auth, role: "counselor" };
    expect(ids(await people("&view=active"))).toEqual(["running"]);
  });

  it("answers as before without a page", async () => {
    const body = (await get(peopleGET, "?channel=email")).body;
    expect(body.meta).toBeUndefined();
    expect(body.data).toHaveLength(PEOPLE.length);
  });
});

describe("numbers per plan", () => {
  it("counts who is getting it and who replied", async () => {
    const stats = (await get(statsGET, "?channel=email")).body.data;
    expect(stats).toEqual([
      { id: "auto", gettingNow: 0, replied: 0 },
      { id: "manual", gettingNow: 2, replied: 2 },
    ]);
  });
});
