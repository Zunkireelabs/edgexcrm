// EDGEX-267: the sweeper runs inside the existing ops-inbox-process job; its failure must not stop the other two jobs.
import { describe, it, expect, vi, beforeEach } from "vitest";

const inbound = vi.fn();
const statuses = vi.fn();
const sweep = vi.fn();
vi.mock("@/lib/inngest/client", () => ({ inngest: { createFunction: (_cfg: unknown, handler: unknown) => handler } }));
vi.mock("@/lib/inbox/process-inbound", () => ({ processInboundEvents: inbound, processPendingStatuses: statuses }));
vi.mock("@/lib/inbox/stuck-queued", () => ({ failStuckQueuedMessages: sweep }));
vi.mock("@/lib/logger", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

async function run() {
  const { inboxProcess } = await import("./inbox-process");
  return (inboxProcess as unknown as () => Promise<Record<string, unknown>>)();
}

beforeEach(() => {
  inbound.mockReset().mockResolvedValue({ processed: 2 });
  statuses.mockReset().mockResolvedValue({ applied: 1 });
  sweep.mockReset().mockResolvedValue({ swept: 3 });
});

describe("ops-inbox-process", () => {
  it("runs inbound, parked statuses and the stuck-message sweeper in one run", async () => {
    const out = await run();
    expect(inbound).toHaveBeenCalledWith(50);
    expect(statuses).toHaveBeenCalledWith(100);
    expect(sweep).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ processed: 2, statuses: { applied: 1 }, stuck: { swept: 3 } });
  });

  it("a sweeper error does not fail the run, and the other two jobs already ran", async () => {
    sweep.mockRejectedValue(new Error("boom"));
    const out = await run();
    expect(inbound).toHaveBeenCalledTimes(1);
    expect(statuses).toHaveBeenCalledTimes(1);
    expect(out).toMatchObject({ processed: 2, stuck: { swept: 0, error: true } });
  });
});
