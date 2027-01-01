import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { fakeTables } from "@/lib/sms/test-fake-db";

const state = vi.hoisted(() => ({ db: null as unknown, allowed: true }));
const guard = () =>
  Promise.resolve(
    state.allowed
      ? { ok: true, auth: { tenantId: "t1", userId: "u1" }, db: state.db }
      : { ok: false, response: new Response(null, { status: 403 }) },
  );
vi.mock("@/lib/email/outbound/api-guard", () => ({ requireEmailCampaignsAccess: () => guard() }));
vi.mock("@/lib/sms/api-guard", () => ({ requireSmsAccess: () => guard() }));
vi.mock("@/lib/email/outbound/tenant-time-zone", () => ({ loadTenantTimeZone: () => Promise.resolve("Asia/Kathmandu") }));
vi.mock("@/lib/logger", () => ({ createRequestLogger: () => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() }) }));

import { loadBlastListSummary, parseBlastListFilters } from "./blast-list";
import * as emailList from "@/app/(main)/api/v1/email-blasts/route";
import * as smsList from "@/app/(main)/api/v1/sms/blasts/route";
import { GET as emailSummary } from "@/app/(main)/api/v1/email-blasts/summary/route";
import { GET as smsSummary } from "@/app/(main)/api/v1/sms/blasts/summary/route";
import { POST as reopen } from "@/app/(main)/api/v1/email-blasts/[id]/reopen/route";

const row = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
  id, name: `Campaign ${id}`, status, deleted_at: null, recipients_total: 0, recipients_sent: 0, recipients_failed: 0, completed_at: null, scheduled_for: null, ...extra,
});

let fake: ReturnType<typeof fakeTables>;
function use(blasts: Record<string, unknown>[], messages: Record<string, unknown>[] = []) {
  fake = fakeTables({ email_blasts: blasts, sms_blasts: blasts.map((b) => ({ ...b })), email_messages: messages });
  state.db = fake.db;
}
beforeEach(() => {
  state.allowed = true;
  use([]);
});

const get = async (route: typeof emailList, query: string) => {
  const res = await route.GET(new NextRequest(`http://x/api?${query}`));
  return { status: res.status, body: await res.json() };
};
const ids = (body: { data: { id: string }[] }) => body.data.map((b) => b.id);

describe.each([["email", emailList], ["sms", smsList as typeof emailList]])("%s list filters", (_name, route) => {
  const rows = () => [
    row("d", "draft"), row("s", "scheduled"), row("ok", "sent"), row("f", "failed"), row("p", "partially_failed"), row("c", "cancelled"),
    row("gone", "draft", { deleted_at: "2026-01-01" }), row("pct", "sent", { name: "50% off" }), row("und", "sent", { name: "a_b" }), row("axb", "sent", { name: "axb" }),
  ];

  it("filters by each status, and is unchanged without one", async () => {
    use(rows());
    expect(ids((await get(route, "")).body)).toHaveLength(9);
    expect(ids((await get(route, "status=draft")).body)).toEqual(["d"]);
    expect(ids((await get(route, "status=scheduled")).body)).toEqual(["s"]);
    expect(ids((await get(route, "status=sent")).body)).toEqual(["und", "pct", "ok", "axb"]);
    expect(ids((await get(route, "status=attention")).body)).toEqual(["p", "f"]);
    expect((await get(route, "status=failed")).status).toBe(422);
  });

  it("searches any case, with % and _ as ordinary characters", async () => {
    use(rows());
    expect(ids((await get(route, "q=campaign%20OK")).body)).toEqual(["ok"]);
    expect(ids((await get(route, "q=%25")).body)).toEqual(["pct"]);
    expect(ids((await get(route, "q=a_b")).body)).toEqual(["und"]);
    expect((await get(route, `q=${"x".repeat(101)}`)).status).toBe(422);
  });

  it("pages, with the filtered total", async () => {
    use(rows());
    const { body } = await get(route, "status=sent&page=2&pageSize=3");
    expect(ids(body)).toEqual(["axb"]);
    expect(body.meta).toMatchObject({ total: 4, totalPages: 2 });
  });

  it("refuses a name of only spaces and trims names", async () => {
    const post = (name: string) =>
      route.POST(new NextRequest("http://x/api", { method: "POST", body: JSON.stringify({ name, body: " ", subject_template: " ", body_template: " " }) }));
    expect((await post("   ")).status).toBe(422);
    expect((await post("  Intake  ")).status).toBe(201);
    const stored = [...fake.tables.email_blasts, ...fake.tables.sms_blasts].map((r) => r.name);
    expect(stored).toEqual(["Intake"]);
  });
});

describe("summary", () => {
  // 2026-12-29 20:00 UTC is already Dec 30 in Kathmandu.
  const now = new Date("2026-12-29T20:00:00Z");
  const done = (id: string, at: string, sent: number, failed = 0) => row(id, "sent", { completed_at: at, recipients_sent: sent, recipients_failed: failed });

  it("counts, and sums by the company's days", async () => {
    use([
      done("today", "2026-12-29T19:00:00Z", 10, 1),
      done("week2", "2026-12-23T10:00:00Z", 20), // Dec 23 there: seven days back
      done("edge", "2026-11-30T19:00:00Z", 30), // Dec 1 there: the 30th day
      done("older", "2026-11-30T10:00:00Z", 40), // Nov 30 there: outside 30 days, inside 6 weeks
      done("ancient", "2026-09-01T00:00:00Z", 999),
      row("d", "draft"), row("f", "failed"), row("x", "sent", { deleted_at: "2026-12-01", completed_at: "2026-12-29T10:00:00Z", recipients_sent: 500 }),
    ]);
    const s = await loadBlastListSummary(state.db as never, "email_blasts", "Asia/Kathmandu", now);
    expect(s.counts).toEqual({ all: 7, draft: 1, scheduled: 0, sent: 5, attention: 1 });
    expect(s.last30).toEqual({ sent: 60, failed: 1, campaigns: 3 });
    expect(s.weeks).toEqual([0, 70, 0, 0, 20, 10]);
  });

  it("does not stop at 1,000 campaigns", async () => {
    use(Array.from({ length: 1500 }, (_, i) => done(`c${i}`, "2026-12-29T10:00:00Z", 1)));
    const s = await loadBlastListSummary(state.db as never, "sms_blasts", "Asia/Kathmandu", now);
    expect(s.last30).toMatchObject({ sent: 1500, campaigns: 1500 });
  });

  it("email: names the next one out and a campaign that was not sent", async () => {
    const soon = new Date(Date.now() + 86_400_000).toISOString();
    use([
      row("later", "scheduled", { scheduled_for: new Date(Date.now() + 2 * 86_400_000).toISOString() }),
      row("soon", "scheduled", { scheduled_for: soon }),
      row("bad", "failed", { failure_reason: "No leads matched.", completed_at: new Date().toISOString() }),
    ]);
    const body = await (await emailSummary()).json();
    expect(body.data.next.id).toBe("soon");
    expect(body.data.problem).toMatchObject({ id: "bad", failure_reason: "No leads matched." });
  });

  it("fails when any read fails, and keeps the list route's guard", async () => {
    fake.failing.add("email_blasts:read");
    fake.failing.add("sms_blasts:read");
    expect((await emailSummary()).status).toBe(503);
    expect((await smsSummary()).status).toBe(503);
    state.allowed = false;
    expect((await emailSummary()).status).toBe(403);
    expect((await smsSummary()).status).toBe(403);
  });
});

it("a search of * cannot become a match-everything wildcard", () => {
  const parsed = parseBlastListFilters(new URLSearchParams("q=*"));
  expect(parsed.ok && parsed.filters.namePattern).toBe("%_%");
});

describe("reopen", () => {
  const failed = () => row("b1", "failed", { failure_reason: "No leads matched.", completed_at: "2026-12-29", scheduled_for: "2026-12-29", scheduled_by: "u1", started_at: "2026-12-29" });
  const call = async () => (await reopen(new NextRequest("http://x", { method: "POST" }), { params: Promise.resolve({ id: "b1" }) })).status;

  it("puts a campaign nobody got back to draft", async () => {
    use([failed()]);
    expect(await call()).toBe(200);
    expect(fake.tables.email_blasts[0]).toMatchObject({ status: "draft", scheduled_for: null, scheduled_by: null, failure_reason: null, started_at: null, completed_at: null });
  });

  it("refuses when any email row is left, or they cannot be checked", async () => {
    use([failed()], [{ id: "m1", source: "blast", source_id: "b1" }]);
    expect(await call()).toBe(409);
    use([failed()]);
    fake.failing.add("email_messages:read");
    expect(await call()).toBe(503);
    expect(fake.tables.email_blasts[0].status).toBe("failed");
  });

  it("refuses every other status, a failed one with recipients, and a deleted one", async () => {
    for (const status of ["draft", "scheduled", "queued", "sending", "throttled", "sent", "partially_failed", "cancelled"]) {
      use([row("b1", status)]);
      expect(await call()).toBe(409);
      expect(fake.tables.email_blasts[0].status).toBe(status);
    }
    use([{ ...failed(), recipients_total: 3 }]);
    expect(await call()).toBe(409);
    use([{ ...failed(), deleted_at: "2026-12-29" }]);
    expect(await call()).toBe(404);
  });

  it("writes nothing when the campaign changes between the check and the write", async () => {
    use([failed()]);
    fake.hooks.fail = (table) => {
      if (table === "email_messages") fake.tables.email_blasts[0].status = "cancelled";
      return false;
    };
    expect(await call()).toBe(409);
    expect(fake.tables.email_blasts[0].status).toBe("cancelled");
  });
});
