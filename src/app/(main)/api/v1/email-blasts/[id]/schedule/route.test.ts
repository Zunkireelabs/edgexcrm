import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { NextRequest } from "next/server";

const guardMock = vi.fn();
vi.mock("@/lib/email/outbound/api-guard", () => ({ requireEmailCampaignsAccess: guardMock }));

const AUTH = {
  userId: "user-1", tenantId: "tenant-1", role: "owner", industryId: "education_consultancy", positionSlug: null, branchId: null,
  permissions: { leadScope: "all", pipelineAccess: "all" },
};
const params = Promise.resolve({ id: "blast-1" });
const req = (body: unknown) => ({ json: () => Promise.resolve(body) }) as unknown as NextRequest;

/** One campaign row; update().eq()/.in() filters apply to it like PostgREST preconditions. */
function setup(row: Record<string, unknown>, timezone: string | null = "Asia/Kathmandu") {
  const blast: Record<string, unknown> = { id: "blast-1", subject_template: "Hi", body_template: "<p>Hi</p>", status: "draft", ...row };
  const db = {
    raw: () => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: () => Promise.resolve({ data: { timezone }, error: null }) }) }) }) }),
    from: () => ({
      select: () => ({ eq: () => ({ is: () => ({ maybeSingle: () => Promise.resolve({ data: { ...blast }, error: null }) }) }) }),
      update: (patch: Record<string, unknown>) => {
        const checks: (() => boolean)[] = [];
        const chain = {
          eq: (c: string, v: unknown) => (checks.push(() => blast[c] === v), chain),
          in: (c: string, v: unknown[]) => (checks.push(() => v.includes(blast[c])), chain),
          select: () => chain,
          maybeSingle: () => {
            if (!checks.every((ok) => ok())) return Promise.resolve({ data: null, error: null });
            Object.assign(blast, patch);
            return Promise.resolve({ data: { ...blast }, error: null });
          },
        };
        return chain;
      },
    }),
  };
  guardMock.mockResolvedValue({ ok: true, auth: AUTH, db });
  return blast;
}

const post = async (send_at_local: unknown) => (await import("./route")).POST(req({ send_at_local }), { params });
const del = async () => (await import("./route")).DELETE(req(null), { params });

describe("schedule a campaign", () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-01T00:00:00Z") }));
  afterEach(() => vi.useRealTimers());

  it("10:00 in Kathmandu is 04:15 UTC", async () => {
    const blast = setup({});
    expect((await post("2027-01-04T10:00")).status).toBe(200);
    expect(blast).toMatchObject({ status: "scheduled", scheduled_for: "2027-01-04T04:15:00.000Z", scheduled_by: "user-1", failure_reason: null });
  });

  it("follows daylight saving in a zone that has it, and falls back to Kathmandu", async () => {
    const summer = setup({}, "Australia/Sydney");
    await post("2027-01-04T10:00");
    expect(summer.scheduled_for).toBe("2027-01-03T23:00:00.000Z");
    vi.setSystemTime(new Date("2027-06-01T00:00:00Z"));
    const winter = setup({}, "Australia/Sydney");
    await post("2027-06-04T10:00");
    expect(winter.scheduled_for).toBe("2027-06-04T00:00:00.000Z");
    const none = setup({}, null);
    await post("2027-06-04T10:00");
    expect(none.scheduled_for).toBe("2027-06-04T04:15:00.000Z");
  });

  it.each([["2027-01-01T05:47", "SCHEDULE_TOO_SOON"], ["2027-05-01T10:00", "SCHEDULE_TOO_FAR"]])("%s is refused: %s", async (at, code) => {
    const blast = setup({});
    const res = await post(at);
    expect(res.status).toBe(422);
    expect((await res.json()).error.code).toBe(code);
    expect(blast.status).toBe("draft");
  });

  it.each(["tomorrow", "2027-02-30T10:00", "2027-01-04T25:00", undefined])("a bad value (%s) is refused", async (at) => {
    setup({});
    expect((await post(at)).status).toBe(422);
  });

  it("changes the time of a scheduled campaign", async () => {
    const blast = setup({ status: "scheduled", scheduled_for: "2027-01-02T00:00:00.000Z" });
    expect((await post("2027-01-05T10:00")).status).toBe(200);
    expect(blast.scheduled_for).toBe("2027-01-05T04:15:00.000Z");
  });

  it.each(["queued", "sending", "sent", "cancelled", "failed"])("409 from %s", async (status) => {
    setup({ status });
    expect((await post("2027-01-04T10:00")).status).toBe(409);
  });

  it("an empty email cannot be scheduled", async () => {
    setup({ body_template: "  " });
    expect((await post("2027-01-04T10:00")).status).toBe(422);
  });

  it("goes back to draft, once", async () => {
    const blast = setup({ status: "scheduled", scheduled_for: "2027-01-02T00:00:00.000Z", scheduled_by: "user-1" });
    expect((await del()).status).toBe(200);
    expect(blast).toMatchObject({ status: "draft", scheduled_for: null, scheduled_by: null });
    expect((await del()).status).toBe(409);
  });

  it("cannot be cancelled once the runner has claimed it", async () => {
    const blast = setup({ status: "queued" });
    const res = await del();
    expect(res.status).toBe(409);
    expect((await res.json()).error.message).toBe("This campaign has already started sending.");
    expect(blast.status).toBe("queued");
  });
});
