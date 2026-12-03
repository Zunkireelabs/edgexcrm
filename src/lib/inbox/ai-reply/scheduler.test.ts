import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("./deps", () => ({ realAiReplyDeps: () => ({}) }));
vi.mock("./holding-deps", () => ({ realHoldingDeps: () => ({}) }));
vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { logger } from "@/lib/logger";
import { createAiReplyScheduler } from "./scheduler";
import type { AiReplyResult } from "./run";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const ev = (conversationId = "c1") => ({ tenantId: "t1", conversationId });
const answered: AiReplyResult = { done: "answered" };

describe("AI reply scheduler", () => {
  it("runs once, after the quiet period, not before", async () => {
    const run = vi.fn().mockResolvedValue(answered);
    const s = createAiReplyScheduler({ run, debounceMs: 5000 });
    s.schedule(ev());
    await vi.advanceTimersByTimeAsync(4999);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith(ev());
  });

  it("a burst of messages restarts the timer and gets ONE run", async () => {
    const run = vi.fn().mockResolvedValue(answered);
    const s = createAiReplyScheduler({ run, debounceMs: 5000 });
    s.schedule(ev());
    await vi.advanceTimersByTimeAsync(3000);
    s.schedule(ev());
    await vi.advanceTimersByTimeAsync(3000);
    s.schedule(ev());
    await vi.advanceTimersByTimeAsync(4999);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("different chats are independent", async () => {
    const run = vi.fn().mockResolvedValue(answered);
    const s = createAiReplyScheduler({ run, debounceMs: 1000 });
    s.schedule(ev("a"));
    s.schedule(ev("b"));
    await vi.advanceTimersByTimeAsync(1000);
    expect(run.mock.calls.map((c) => c[0].conversationId).sort()).toEqual(["a", "b"]);
  });

  it("never runs a chat twice at once: a message that arrives mid-run queues exactly one more run afterwards", async () => {
    let release!: () => void;
    const run = vi.fn().mockImplementationOnce(() => new Promise<AiReplyResult>((r) => (release = () => r(answered)))).mockResolvedValue(answered);
    const s = createAiReplyScheduler({ run, debounceMs: 1000 });
    s.schedule(ev());
    await vi.advanceTimersByTimeAsync(1000);          // first run starts and is "thinking"
    expect(s.running()).toBe(1);
    s.schedule(ev());
    await vi.advanceTimersByTimeAsync(1000);          // timer fires while the first run is still going
    expect(run).toHaveBeenCalledTimes(1);             // ...but it did not start a second concurrent run
    release();
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(1000);          // the queued run, after its own quiet period
    expect(run).toHaveBeenCalledTimes(2);
    expect(s.running()).toBe(0);
  });

  it("when the answer was dropped because the visitor wrote again, runs again to answer the whole burst", async () => {
    const run = vi.fn().mockResolvedValueOnce({ done: "skipped", reason: "newer_message" }).mockResolvedValue(answered);
    const s = createAiReplyScheduler({ run, debounceMs: 1000 });
    s.schedule(ev());
    await vi.advanceTimersByTimeAsync(1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("does not run again after an ordinary skip or an answer", async () => {
    const run = vi.fn().mockResolvedValue({ done: "skipped", reason: "human_owns_chat" });
    const s = createAiReplyScheduler({ run, debounceMs: 1000 });
    s.schedule(ev());
    await vi.advanceTimersByTimeAsync(10_000);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("a failing run is logged and dropped, and the next message still works", async () => {
    const run = vi.fn().mockRejectedValueOnce(new Error("boom")).mockResolvedValue(answered);
    const s = createAiReplyScheduler({ run, debounceMs: 1000 });
    s.schedule(ev());
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.running()).toBe(0);
    s.schedule(ev());
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("tells the failure path (the sorry-for-the-wait reply) when the AI was on but could not answer, with the reason, and only then", async () => {
    for (const [result, code] of [
      [{ done: "skipped", reason: "search_failed", detail: "search_timeout" }, "search_timeout"],
      [{ done: "skipped", reason: "search_failed" }, "search_error"],
      [{ done: "skipped", reason: "empty_answer" }, "empty_answer"],
      [{ done: "skipped", reason: "send_failed" }, "send_failed"],
    ] as [AiReplyResult, string][]) {
      const onAiFailed = vi.fn();
      const s = createAiReplyScheduler({ run: vi.fn().mockResolvedValue(result), debounceMs: 10, onAiFailed });
      s.schedule(ev());
      await vi.advanceTimersByTimeAsync(10);
      expect(onAiFailed).toHaveBeenCalledWith(ev(), code);
    }
    for (const result of [answered, { done: "skipped", reason: "human_owns_chat" }, { done: "skipped", reason: "taken_while_thinking" }, { done: "handed_over", reason: "out_of_knowledge" }] as AiReplyResult[]) {
      const onAiFailed = vi.fn();
      const s = createAiReplyScheduler({ run: vi.fn().mockResolvedValue(result), debounceMs: 10, onAiFailed });
      s.schedule(ev());
      await vi.advanceTimersByTimeAsync(10);
      expect(onAiFailed).not.toHaveBeenCalled();
    }
  });

  it("a run that throws also gets the sorry-for-the-wait reply", async () => {
    const onAiFailed = vi.fn();
    const s = createAiReplyScheduler({ run: vi.fn().mockRejectedValue(new Error("429")), debounceMs: 10, onAiFailed });
    s.schedule(ev());
    await vi.advanceTimersByTimeAsync(10);
    expect(onAiFailed).toHaveBeenCalledWith(ev(), "error");
  });

  describe("one 'AI reply timing' line per run, with no visitor words", () => {
    const timingCalls = () => (logger.info as ReturnType<typeof vi.fn>).mock.calls.filter((c) => c[1] === "AI reply timing").map((c) => c[0]);
    beforeEach(() => (logger.info as ReturnType<typeof vi.fn>).mockClear());

    it("an answered run logs conversationId, debounceMs, searchMs, mode, outcome, sendMs, totalMs", async () => {
      const run = vi.fn().mockResolvedValue({ done: "answered", timing: { searchMs: 2500, mode: "rich", sendMs: 300 } });
      const s = createAiReplyScheduler({ run, debounceMs: 2000 });
      s.schedule(ev("c9"));
      await vi.advanceTimersByTimeAsync(2000);
      expect(timingCalls()).toEqual([{ conversationId: "c9", debounceMs: 2000, searchMs: 2500, mode: "rich", outcome: "answered", sendMs: 300, totalMs: 2000, webhookLagMs: null, endToEndMs: null }]);
    });
    it("with the webhook's arrival and the message's created_at it adds webhookLagMs and endToEndMs", async () => {
      const t0 = Date.now();
      const run = vi.fn().mockResolvedValue({ done: "answered", timing: { searchMs: 100, mode: "rich", sendMs: 100 } });
      const s = createAiReplyScheduler({ run, debounceMs: 2000 });
      s.schedule({ ...ev("c9"), createdAtMs: t0 - 1500, receivedAt: t0 + 500 });
      await vi.advanceTimersByTimeAsync(2000);
      expect(timingCalls()[0]).toMatchObject({ webhookLagMs: 2000, endToEndMs: 3500 });
    });
    it("a per-call debounce of 0 runs at once (taps); others keep the configured quiet period", async () => {
      const run = vi.fn().mockResolvedValue({ done: "answered" });
      const s = createAiReplyScheduler({ run, debounceMs: 2000 });
      s.schedule(ev("tap"), 0);
      await vi.advanceTimersByTimeAsync(0);
      expect(run).toHaveBeenCalledTimes(1);
      s.schedule(ev("typed"));
      await vi.advanceTimersByTimeAsync(1999);
      expect(run).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(run).toHaveBeenCalledTimes(2);
    });
    it("outcomes: handed_over, skipped:<reason>, failed:<reason> (with the failure message's send time)", async () => {
      const cases: [AiReplyResult, string][] = [
        [{ done: "handed_over", reason: "out_of_knowledge" }, "handed_over"],
        [{ done: "skipped", reason: "taken_while_thinking" }, "skipped:taken_while_thinking"],
        [{ done: "skipped", reason: "search_failed", detail: "search_timeout", timing: { searchMs: 12000, mode: "rich", sendMs: null } }, "failed:search_timeout"],
      ];
      for (const [result, outcome] of cases) {
        (logger.info as ReturnType<typeof vi.fn>).mockClear();
        const s = createAiReplyScheduler({ run: vi.fn().mockResolvedValue(result), debounceMs: 10, onAiFailed: vi.fn().mockResolvedValue({ sendMs: 150 }) });
        s.schedule(ev());
        await vi.advanceTimersByTimeAsync(10);
        const [line] = timingCalls();
        expect(line.outcome).toBe(outcome);
        if (outcome.startsWith("failed")) expect(line).toMatchObject({ searchMs: 12000, mode: "rich", sendMs: 150 });
      }
    });
    it("a thrown run logs failed:error, and the line carries only ids and numbers", async () => {
      const s = createAiReplyScheduler({ run: vi.fn().mockRejectedValue(new Error("boom")), debounceMs: 10, onAiFailed: vi.fn() });
      s.schedule(ev());
      await vi.advanceTimersByTimeAsync(10);
      const [line] = timingCalls();
      expect(line.outcome).toBe("failed:error");
      expect(Object.keys(line).sort()).toEqual(["conversationId", "debounceMs", "endToEndMs", "mode", "outcome", "searchMs", "sendMs", "totalMs", "webhookLagMs"]);
    });
  });
});
