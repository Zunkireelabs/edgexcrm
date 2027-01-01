import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { NextRequest } from "next/server";
import { fakeTables } from "./test-fake-db";

const h = vi.hoisted(() => ({ fake: null as unknown, send: vi.fn(), smsOn: vi.fn(), tenantOn: vi.fn(), notify: vi.fn() }));
const fake = () => h.fake as ReturnType<typeof fakeTables>;

vi.mock("@/lib/supabase/scoped", () => ({ scopedClientForTenant: () => Promise.resolve(fake().db) }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: () => Promise.resolve(fake().db) }));
vi.mock("@/lib/inngest/client", () => ({ inngest: { send: h.send, createFunction: vi.fn(() => ({})) } }));
vi.mock("@/lib/sms/flag", () => ({ isSmsEnabled: h.smsOn, isSmsEnabledForTenant: h.tenantOn }));
vi.mock("@/lib/sms/send", () => ({ sendQueuedBatch: vi.fn() }));
vi.mock("@/lib/sms/api-guard", () => ({ requireSmsAccess: () => Promise.resolve({ ok: true, auth: { tenantId: "t1" }, db: fake().db }) }));
vi.mock("@/lib/notifications", () => ({
  createNotification: vi.fn(),
  createNotifications: h.notify,
  getTenantAdminRecipients: () => Promise.resolve(["u1"]),
  NotificationTypes: { SMS_CAMPAIGN_FAILED: "sms_campaign.failed" },
}));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
  createRequestLogger: () => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));

const { claimScheduled, claimSending, finalizeBlast, loadBatchIds } = await import("@/lib/inngest/functions/sms-blast-send");
const { runDueSmsBlasts } = await import("./scheduled-runner");
const { POST: cancel } = await import("@/app/(main)/api/v1/sms/blasts/[id]/cancel/route");

const NOW = "2027-01-03T10:00:00.000Z";
const DUE = "2027-01-03T09:59:00+00:00"; // the shape the database hands back
const STAMP = "2027-01-03T10:00:01.000Z";

function setup(blast: Record<string, unknown> = {}) {
  h.fake = fakeTables({
    sms_blasts: [{ id: "b1", tenant_id: "t1", name: "Intake", status: "scheduled", scheduled_for: DUE, reserved_credits: 20, started_at: null, deleted_at: null, ...blast }],
    sms_messages: [{ id: "m1", blast_id: "b1", status: "queued" }],
  });
  return fake().tables.sms_blasts[0];
}
const doCancel = () => cancel({} as NextRequest, { params: Promise.resolve({ id: "b1" }) });
const settles = () => fake().rpcCalls.filter((c) => c.fn === "sms_credits_settle");

beforeEach(() => {
  vi.useFakeTimers({ now: new Date(NOW), toFake: ["Date"] });
  h.send.mockReset().mockResolvedValue(undefined);
  h.smsOn.mockReset().mockReturnValue(true);
  h.tenantOn.mockReset().mockResolvedValue(true);
  h.notify.mockReset();
});
afterEach(() => vi.useRealTimers());

describe("the timer", () => {
  it("emits only for due, scheduled, undeleted campaigns, with the same id every pass, and changes no status", async () => {
    const row = setup();
    fake().tables.sms_blasts.push(
      { ...row, id: "later", scheduled_for: "2027-01-03T10:30:00+00:00" },
      { ...row, id: "gone", deleted_at: NOW },
      { ...row, id: "stopped", status: "cancelled" },
    );
    await runDueSmsBlasts();
    await runDueSmsBlasts();
    expect(h.send).toHaveBeenCalledTimes(2);
    const [first, second] = h.send.mock.calls.map((c) => c[0]);
    expect(first).toEqual({ id: `sms-blast-b1-${Date.parse(DUE)}-0`, name: "sms/blast.send", data: { tenantId: "t1", blastId: "b1", scheduledFor: DUE } });
    expect(second).toEqual(first);
    expect(row.status).toBe("scheduled");
  });

  it("keeps one event id for 15 minutes, then a new one, so a run that died is tried again", async () => {
    setup();
    for (const at of ["10:00:00", "10:13:59", "10:14:00", "10:28:59"]) {
      vi.setSystemTime(new Date(`2027-01-03T${at}Z`)); // due at 09:59
      await runDueSmsBlasts();
    }
    const ids = h.send.mock.calls.map((c) => c[0].id);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[1]);
    expect(ids[3]).toBe(ids[2]);
    // Whichever run claims first wins; the one from the other period exits.
    expect(await claimScheduled("t1", "b1", DUE, STAMP)).toBe(true);
    expect(await claimScheduled("t1", "b1", DUE, "2027-01-03T10:14:00.000Z")).toBe(false);
  });

  it("keeps trying after an event could not be sent", async () => {
    setup();
    h.send.mockRejectedValueOnce(new Error("down"));
    await runDueSmsBlasts();
    await runDueSmsBlasts();
    expect(h.send).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["SMS is off for the company", () => h.tenantOn.mockResolvedValue(false), {}],
    ["it is over a day late", () => {}, { scheduled_for: "2027-01-01T09:00:00+00:00" }],
  ])("does not send when %s: fails it once, returns the credits and tells the admins", async (_name, arrange, blast) => {
    const row = setup(blast);
    arrange();
    await runDueSmsBlasts();
    await runDueSmsBlasts();
    expect(h.send).not.toHaveBeenCalled();
    expect(row.status).toBe("failed");
    expect(fake().tables.sms_messages[0].status).toBe("cancelled");
    expect(settles()).toHaveLength(1);
    expect(settles()[0].args).toMatchObject({ p_reserved: 20, p_actual: 0 });
    expect(h.notify).toHaveBeenCalledTimes(1);
  });

  it("touches nothing on a server with SMS switched off", async () => {
    const row = setup();
    h.smsOn.mockReturnValue(false);
    await runDueSmsBlasts();
    expect(h.send).not.toHaveBeenCalled();
    expect(row.status).toBe("scheduled");
  });
});

describe("the job's claim", () => {
  it("takes a scheduled campaign once: its own retry carries on, a second run does not", async () => {
    const row = setup();
    expect(await claimScheduled("t1", "b1", DUE, STAMP)).toBe(true);
    expect(row.status).toBe("queued");
    expect(await claimScheduled("t1", "b1", DUE, STAMP)).toBe(true);
    expect(await claimScheduled("t1", "b1", DUE, "2027-01-03T10:00:31.000Z")).toBe(false);
  });

  it.each([
    ["the time was changed", { scheduled_for: "2027-01-05T09:00:00+00:00" }],
    ["it was cancelled", { status: "cancelled" }],
    ["it was deleted", { deleted_at: NOW }],
  ])("takes nothing when %s", async (_name, blast) => {
    const row = setup(blast);
    const before = { ...row };
    expect(await claimScheduled("t1", "b1", DUE, STAMP)).toBe(false);
    expect(row).toEqual(before);
  });

  it("goes queued -> sending, also on a retry", async () => {
    const row = setup({ status: "queued" });
    expect(await claimSending("t1", "b1")).toBe(true);
    expect(row.status).toBe("sending");
    expect(await claimSending("t1", "b1")).toBe(true);
  });
});

describe("cancel against the claim", () => {
  it("cancel first: one settle, and the job gets nothing", async () => {
    const row = setup();
    expect((await doCancel()).status).toBe(200);
    expect(row.status).toBe("cancelled");
    expect(settles()).toHaveLength(1);
    expect(await claimScheduled("t1", "b1", DUE, STAMP)).toBe(false);
    expect((await doCancel()).status).toBe(409);
    expect(settles()).toHaveLength(1);
  });

  // The job moves the campaign between cancel's read and its write.
  it.each([
    ["claimed it", "queued", 1],
    ["started sending", "sending", 0],
  ])("the job %s first: cancel reads again, and settles %s -> %i time(s)", async (_name, movedTo, times) => {
    const row = setup({ status: movedTo === "sending" ? "queued" : "scheduled" });
    const { from } = fake().db;
    let moved = false;
    fake().db.from = (table: string) => {
      const query = from(table);
      const update = query.update;
      query.update = (patch) => {
        if (table === "sms_blasts" && !moved) {
          moved = true;
          row.status = movedTo;
        }
        return update(patch);
      };
      return query;
    };
    expect((await doCancel()).status).toBe(200);
    expect(row.status).toBe("cancelled");
    expect(settles()).toHaveLength(times);
  });
});

describe("a failed read or write never decides how a campaign ended", () => {
  const sentAll = () => {
    const row = setup({ status: "sending" });
    fake().tables.sms_messages[0].status = "submitted";
    return row;
  };

  it.each([
    "sms_blasts:read",
    "sms_blasts:write",
    "sms_messages:read",
    "sms_messages:write",
  ] as const)("finalizeBlast throws when %s fails, and a retry ends as sent", async (what) => {
    const row = sentAll();
    fake().failing.add(what);
    await expect(finalizeBlast("t1", "b1", 20, 20, null)).rejects.toThrow("boom");
    expect(row.status).toBe("sending");
    fake().failing.clear();
    expect((await finalizeBlast("t1", "b1", 20, 20, null)).finalStatus).toBe("sent");
    expect(row.status).toBe("sent");
  });

  it.each(["sms_blasts:read", "sms_messages:read"] as const)("loading a batch throws when %s fails, instead of saying nobody is left", async (what) => {
    setup({ status: "sending" });
    fake().failing.add(what);
    await expect(loadBatchIds("t1", "b1")).rejects.toThrow("boom");
  });
});
