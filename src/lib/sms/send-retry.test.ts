// A failed send that is edited and sent again: only the new text and people, one credit hold, a correct settle.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { NextRequest } from "next/server";
import { fakeTables } from "./test-fake-db";

const h = vi.hoisted(() => ({ fake: null as unknown, send: vi.fn(), audience: [] as string[] }));
const fake = () => h.fake as ReturnType<typeof fakeTables>;

vi.mock("@/lib/supabase/scoped", () => ({ scopedClientForTenant: () => Promise.resolve(fake().db) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: () => Promise.resolve({}), createServiceClient: () => Promise.resolve(fake().db) }));
vi.mock("@/lib/inngest/client", () => ({ inngest: { send: h.send, createFunction: vi.fn((_config, handler) => handler) } }));
vi.mock("@/lib/sms/api-guard", () => ({ requireSmsAccess: () => Promise.resolve({ ok: true, auth: { tenantId: "t1" }, db: fake().db }) }));
vi.mock("@/lib/sms/audience", () => ({
  resolveAudience: () =>
    Promise.resolve({
      ok: true,
      audience: { matched: h.audience.length, sendable: h.audience.map((id) => ({ leadId: id, phone: id, phoneE164: `+977${id}`, lead: {} })), suppressed: [], excluded: {} },
    }),
}));
vi.mock("@/lib/sms/settings", () => ({
  loadTenantSmsSettings: () => Promise.resolve({ max_recipients_per_blast: 500, quiet_hours_enabled: false }),
  resolveTenantTimezone: () => Promise.resolve("Asia/Kathmandu"),
}));
vi.mock("@/lib/sms/compose", () => ({ composeRecipientMessage: (_s: unknown, body: string) => ({ text: body, segments: { encoding: "gsm7", segments: 1, credits: 1 } }) }));
vi.mock("@/lib/sms/optout", () => ({ ensureOptOutTokens: (_db: unknown, list: { phoneE164: string }[]) => Promise.resolve(new Map(list.map((r) => [r.phoneE164, "t"]))) }));
vi.mock("@/lib/sms/send", () => ({ sendQueuedBatch: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ createNotification: vi.fn(), getTenantAdminRecipients: vi.fn() }));
vi.mock("@/lib/logger", () => ({
  logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn() },
  createRequestLogger: () => ({ error: vi.fn(), info: vi.fn(), warn: vi.fn() }),
}));

const { POST: send } = await import("@/app/(main)/api/v1/sms/blasts/[id]/send/route");
const { PATCH, DELETE } = await import("@/app/(main)/api/v1/sms/blasts/[id]/route");
const { claimSending, smsBlastSend, finalizeBlast } = await import("@/lib/inngest/functions/sms-blast-send");
const { findUnsettledTerminalBlasts } = await import("@/lib/inngest/functions/sms-credit-reaper");
const { DRAFT_LEASE_MS } = await import("./draft-lease");

const params = { params: Promise.resolve({ id: "b1" }) };
const req = (body?: unknown) => ({ text: () => Promise.resolve(body ? JSON.stringify(body) : ""), json: () => Promise.resolve(body) }) as unknown as NextRequest;
const post = async () => {
  const res = await send(req(), params);
  return { status: res.status, code: ((await res.json()) as { error?: { code: string; message: string } }).error };
};

const blast = () => fake().tables.sms_blasts[0];
const texts = () => fake().tables.sms_messages.map((m) => [m.lead_id, m.body]);
const account = () => fake().tables.sms_credit_accounts[0] as { balance: number; reserved: number };
const ledger = (reason: string) => (fake().tables.sms_credit_ledger ?? []).filter((l) => l.reason === reason);

function setup(balance = 100) {
  h.fake = fakeTables({
    sms_blasts: [{ id: "b1", body: "old text", audience_filter: null, status: "draft", started_at: null, deleted_at: null, reserved_credits: null }],
    sms_messages: [],
    sms_credit_accounts: [{ balance, reserved: 0 }],
    sms_credit_ledger: [],
  });
  h.audience = ["1", "2", "3"];
}
const edit = (audience: string[]) => {
  blast().body = "new text";
  h.audience = audience;
};
/** A first attempt that held the credits and then failed at the final move. */
async function failedOnce() {
  fake().hooks.fail = (table, op, values) => table === "sms_blasts" && op === "update" && values?.status === "queued";
  expect((await post()).status).toBe(503);
  fake().hooks.fail = undefined;
}

beforeEach(() => {
  h.send.mockReset().mockResolvedValue(undefined);
  setup();
});
afterEach(() => vi.useRealTimers());

describe("sending again after a failure", () => {
  type Fail = NonNullable<ReturnType<typeof fakeTables>["hooks"]["fail"]>;
  const steps: [string, Fail | "event"][] = [
    ["saving rows", (t, op) => t === "sms_messages" && op === "insert"],
    ["checking the saved rows", (t, op) => t === "sms_messages" && op === "select" && fake().tables.sms_messages.length > 0],
    ["holding credits", (t) => t === "sms_credits_reserve"],
    ["the final move", (t, op, v) => t === "sms_blasts" && op === "update" && v?.status === "queued"],
    ["sending the event", "event"],
  ];

  it.each(steps)("failed at %s: the lock is released and the retry uses only the new text and people, one hold", async (_name, how) => {
    if (how === "event") h.send.mockRejectedValueOnce(new Error("down"));
    else fake().hooks.fail = how;
    await post().catch(() => {});
    expect(blast()).toMatchObject({ status: "draft", started_at: null });
    fake().hooks.fail = undefined;

    edit(["2", "4"]);
    expect((await post()).status).toBe(200);
    expect(texts()).toEqual([["2", "new text"], ["4", "new text"]]);
    expect(ledger("reserve")).toHaveLength(1);
    expect(blast().reserved_credits).toBe(account().reserved);
  }, 10_000);

  it.each([
    ["lower", ["2"]],
    ["the same", ["4", "5", "6"]],
    ["higher", ["4", "5", "6", "7", "8"]],
  ])("a new cost that is %s than the hold settles correctly", async (_name, audience) => {
    await failedOnce();
    edit(audience);
    expect((await post()).status).toBe(200);
    expect(blast()).toMatchObject({ reserved_credits: 3, estimated_credits: audience.length });

    fake().tables.sms_messages.forEach((m) => (m.status = "submitted"));
    await finalizeBlast("t1", "b1", blast().reserved_credits as number, audience.length, null);
    expect(account()).toMatchObject({ balance: 100 - audience.length, reserved: 0 });
  });

  it("works when the whole balance is already held, and refuses only what the balance cannot cover", async () => {
    setup(3);
    await failedOnce();
    edit(["1", "2", "3", "4"]);
    expect((await post()).code).toMatchObject({ code: "INSUFFICIENT_CREDITS", details: { shortfall: 1, balance: 0 } });
    edit(["1", "2", "4"]);
    expect((await post()).status).toBe(200);
  });

  it.each(["submitted", "sending", "failed", "delivered", "cancelled"])("is refused when a row is %s", async (status) => {
    await failedOnce();
    fake().tables.sms_messages[0].status = status;
    const res = await post();
    expect(res.status).toBe(409);
    expect(res.code?.message).toMatch(/already went out/);
    expect(fake().tables.sms_messages).toHaveLength(3);
    expect(blast().started_at).toBeNull();
  });

  it("is refused once the credits are settled, and when the ledger cannot be read", async () => {
    fake().failing.add("sms_credit_ledger:read");
    expect((await post()).status).toBe(503);
    expect(fake().rpcCalls).toHaveLength(0);
    expect(blast().started_at).toBeNull();
    fake().failing.clear();

    fake().tables.sms_credit_ledger = [{ ref_type: "sms_blast", ref_id: "b1", reason: "settle", delta: 0 }];
    expect((await post()).code?.message).toMatch(/Make a new campaign/);
    expect(fake().tables.sms_messages).toHaveLength(0);
  });

  it("scheduling after a failure keeps the one hold and leaves started_at empty", async () => {
    await failedOnce();
    const local = new Date(Date.now() + 86_400_000).toISOString().slice(0, 16);
    expect((await send(req({ send_at_local: local }), params)).status).toBe(200);
    expect(blast()).toMatchObject({ status: "scheduled", started_at: null, reserved_credits: 3 });
    expect(ledger("reserve")).toHaveLength(1);
  });
});

describe("one send at a time", () => {
  it("refuses a second send, an edit and a delete while the first is preparing", async () => {
    let during: number[] = [];
    const resolve = h.send;
    resolve.mockImplementation(async () => undefined);
    fake().hooks.fail = (table, op) => {
      if (table === "sms_messages" && op === "insert" && !during.length) {
        during = [0];
        fake().hooks.fail = undefined;
        void Promise.all([send(req(), params), PATCH(req({ body: "sneaky" }), params), DELETE(req(), params)]).then((all) => (during = all.map((r) => r.status)));
      }
      return false;
    };
    expect((await post()).status).toBe(200);
    await vi.waitFor(() => expect(during).toEqual([409, 409, 409]));
    expect(blast().body).toBe("old text");
    expect(ledger("reserve")).toHaveLength(1);
  });

  it("an expired lock can be taken over, a live one cannot", async () => {
    blast().started_at = new Date(Date.now() - 60_000).toISOString();
    expect((await post()).status).toBe(409);
    blast().started_at = new Date(Date.now() - DRAFT_LEASE_MS - 1000).toISOString();
    expect((await PATCH(req({ body: "new text" }), params)).status).toBe(200);
    expect((await post()).status).toBe(200);
  });
});

describe("a late event from an earlier attempt", () => {
  const step = { run: (_id: string, fn: () => unknown) => fn(), sleepUntil: vi.fn(), sendEvent: vi.fn() };
  const job = smsBlastSend as unknown as (arg: unknown) => Promise<{ skipped?: boolean; reason?: string }>;

  it("does nothing, while the current attempt's event and an unstamped one still claim", async () => {
    blast().status = "queued";
    blast().started_at = "2027-01-03T10:05:00+00:00";
    const stale = await job({ event: { data: { tenantId: "t1", blastId: "b1", stamp: "2027-01-03T10:00:00.000Z" }, ts: 1 }, step });
    expect(stale).toMatchObject({ skipped: true, reason: "an earlier attempt's event" });
    expect(await claimSending("t1", "b1", "2027-01-03T10:00:00.000Z")).toBe(false);
    blast().status = "cancelled";
    expect(await claimSending("t1", "b1", "2027-01-03T10:00:00.000Z")).toBe(false);
    blast().status = "queued";
    expect(await claimSending("t1", "b1", "2027-01-03T10:05:00.000Z")).toBe(true);
    blast().status = "queued";
    expect(await claimSending("t1", "b1")).toBe(true);
  });
});

describe("deleting a draft", () => {
  it("with a hold: hidden as cancelled, and the credits come back", async () => {
    await failedOnce();
    expect((await DELETE(req(), params)).status).toBe(200);
    expect(blast()).toMatchObject({ status: "cancelled", reserved_credits: 3, started_at: null });
    expect(blast().deleted_at).toEqual(expect.any(String));
    expect(account()).toMatchObject({ balance: 100, reserved: 0 });
  });

  it("with a hold whose settle fails: left for the credit clean-up job", async () => {
    await failedOnce();
    fake().hooks.fail = (what) => what === "sms_credits_settle";
    expect((await DELETE(req(), params)).status).toBe(200);
    // the reaper's query uses .not() and .gt(), which the fake does not need for one row
    const { from } = fake().db;
    fake().db.from = (table) => Object.assign(from(table), { not: function () { return this; }, gt: function () { return this; } });
    expect((await findUnsettledTerminalBlasts()).map((b) => [b.id, b.reserved_credits])).toEqual([["b1", 3]]);
  });

  it("without a hold: deleted as before", async () => {
    expect((await DELETE(req(), params)).status).toBe(200);
    expect(fake().tables.sms_blasts).toHaveLength(0);
    expect(fake().rpcCalls).toHaveLength(0);
  });
});
