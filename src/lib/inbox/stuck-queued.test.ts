// EDGEX-267: the sweeper that turns outbound messages stuck on "queued" into "failed (uncertain)". Mocked, no DB.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { fakeSupabase } from "@/test/fake-supabase";
import { isRetryableStoredError, displayStoredError } from "./meta-errors";

const createServiceClientMock = vi.fn();
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: createServiceClientMock }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const NOW = new Date("2026-12-14T12:00:00.000Z");
const OLD = "2026-12-14T11:40:00.000Z"; // 20 min ago
const FRESH = "2026-12-14T11:58:00.000Z"; // 2 min ago

const row = (id: string, o: Record<string, unknown> = {}) => ({
  id, tenant_id: "t1", conversation_id: "c1", direction: "outbound", status: "queued", queued_at: OLD, created_at: OLD, error: null, ...o,
});

async function sweep(rows: Record<string, unknown>[]) {
  const fake = fakeSupabase({ messages: rows });
  createServiceClientMock.mockResolvedValue(fake.db);
  const { failStuckQueuedMessages } = await import("./stuck-queued");
  const result = await failStuckQueuedMessages(NOW);
  return { fake, result, status: (id: string) => fake.tables.messages.find((r) => r.id === id)?.status };
}

beforeEach(() => createServiceClientMock.mockReset());

describe("failStuckQueuedMessages", () => {
  it("an old queued outbound message becomes failed with the uncertain text", async () => {
    const { result, status, fake } = await sweep([row("m1")]);
    expect(result).toEqual({ swept: 1 });
    expect(status("m1")).toBe("failed");
    expect(String(fake.tables.messages[0].error)).toContain("may or may not have reached the student");
  });

  it("a fresh queued message is untouched", async () => {
    const { result, status } = await sweep([row("m1", { queued_at: FRESH, created_at: FRESH })]);
    expect(result.swept).toBe(0);
    expect(status("m1")).toBe("queued");
  });

  it("an old created_at with a FRESH queued_at (approved old draft / retry) is NOT swept", async () => {
    const { result, status } = await sweep([row("m1", { created_at: "2026-12-10T09:00:00.000Z", queued_at: FRESH })]);
    expect(result.swept).toBe(0);
    expect(status("m1")).toBe("queued");
  });

  it("a row with no queued_at falls back to created_at (rows stuck before the column existed)", async () => {
    const { status } = await sweep([row("old", { queued_at: null }), row("new", { queued_at: null, created_at: FRESH })]);
    expect(status("old")).toBe("failed");
    expect(status("new")).toBe("queued");
  });

  it("never touches sent, delivered, read, failed, draft rows or inbound messages", async () => {
    const rows = ["sent", "delivered", "read", "failed", "draft"].map((s) => row(`m-${s}`, { status: s, error: s === "failed" ? "[131026] x" : null }));
    rows.push(row("in", { direction: "inbound", status: "queued" }));
    const { result, status, fake } = await sweep(rows);
    expect(result.swept).toBe(0);
    for (const r of rows) expect(status(r.id as string)).toBe(r.status);
    expect(fake.tables.messages.find((r) => r.id === "m-failed")?.error).toBe("[131026] x");
  });

  it("the write is guarded by status=queued (never overwrites a send that just finished)", async () => {
    const { fake } = await sweep([row("m1")]);
    const update = fake.calls.find((c) => c.table === "messages" && c.op === "update");
    expect(update?.filters).toEqual(expect.arrayContaining([["eq", "status", "queued"], ["eq", "direction", "outbound"]]));
  });

  it("is capped at 200 per run and a second run picks up the rest", async () => {
    const rows = Array.from({ length: 205 }, (_, i) => row(`m${i}`));
    const fake = fakeSupabase({ messages: rows });
    createServiceClientMock.mockResolvedValue(fake.db);
    const { failStuckQueuedMessages } = await import("./stuck-queued");
    expect((await failStuckQueuedMessages(NOW)).swept).toBe(200);
    expect((await failStuckQueuedMessages(NOW)).swept).toBe(5);
    expect((await failStuckQueuedMessages(NOW)).swept).toBe(0);
  });

  it("a second run changes nothing", async () => {
    const { fake } = await sweep([row("m1")]);
    const { failStuckQueuedMessages } = await import("./stuck-queued");
    expect(await failStuckQueuedMessages(NOW)).toEqual({ swept: 0 });
    expect(fake.tables.messages[0].status).toBe("failed");
  });

  it("the swept text has no [code] prefix, so there is no Retry button", async () => {
    const { fake } = await sweep([row("m1")]);
    const stored = fake.tables.messages[0].error as string;
    expect(stored.startsWith("[")).toBe(false);
    expect(isRetryableStoredError(stored)).toBe(false);
    expect(displayStoredError(stored)).toBe(stored);
  });

  it("a read error throws (the cron wrapper catches it)", async () => {
    createServiceClientMock.mockResolvedValue({
      from: () => ({ select: () => ({ eq: () => ({ eq: () => ({ lt: () => ({ limit: () => Promise.resolve({ data: null, error: { message: "boom" } }) }) }) }) }) }),
    });
    const { failStuckQueuedMessages } = await import("./stuck-queued");
    await expect(failStuckQueuedMessages(NOW)).rejects.toThrow("stuck-queued");
  });
});
