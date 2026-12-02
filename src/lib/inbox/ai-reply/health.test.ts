import { describe, it, expect, vi } from "vitest";
import { createAiChatHealth, HEALTH_QUESTION, HEALTH_SITE_ID, HEALTH_TIMEOUT_MS } from "./health";
import { SearchTimeoutError } from "./search-client";

const env = () => ({ url: "https://api.example.com", key: "k" });
const answer = { answer: "Hi there!", needsHuman: false, reason: null, blocks: [] };

function make(ask: ReturnType<typeof vi.fn>, startAt = 1_000_000) {
  let t = startAt;
  const h = createAiChatHealth({ ask, env, now: () => t });
  return { h, advance: (ms: number) => (t += ms) };
}

describe("AI chat health check", () => {
  it("asks 'hello' for admizz-test as text with a 5 s timeout, and is ok when it answers", async () => {
    const ask = vi.fn().mockResolvedValue(answer);
    const { h } = make(ask);
    expect(await h.check()).toEqual({ ok: true, ms: 0 });
    expect(ask).toHaveBeenCalledWith(expect.objectContaining({ siteId: HEALTH_SITE_ID, question: HEALTH_QUESTION, timeoutMs: HEALTH_TIMEOUT_MS }));
    expect(ask.mock.calls[0][0].rich).toBeUndefined();     // text channel
    expect([HEALTH_SITE_ID, HEALTH_QUESTION, HEALTH_TIMEOUT_MS]).toEqual(["admizz-test", "hello", 5000]);
  });

  it("reports a timeout, an error and an empty answer with a reason code only", async () => {
    expect(await make(vi.fn().mockRejectedValue(new SearchTimeoutError(5000))).h.check()).toMatchObject({ ok: false, reason: "timeout" });
    expect(await make(vi.fn().mockRejectedValue(new Error("secret internals"))).h.check()).toMatchObject({ ok: false, reason: "error" });
    expect(await make(vi.fn().mockResolvedValue({ ...answer, answer: "  " })).h.check()).toMatchObject({ ok: false, reason: "empty_answer" });
    const result = await make(vi.fn().mockRejectedValue(new Error("secret internals"))).h.check();
    expect(JSON.stringify(result)).not.toContain("secret");
  });

  it("is not_configured (and makes no call) when the AI server settings are missing", async () => {
    const ask = vi.fn();
    const h = createAiChatHealth({ ask, env: () => null });
    expect(await h.check()).toEqual({ ok: false, ms: 0, reason: "not_configured" });
    expect(ask).not.toHaveBeenCalled();
  });

  it("makes at most ONE real call per 60 s: the cached result is returned in between, then a fresh call", async () => {
    const ask = vi.fn().mockResolvedValue(answer);
    const { h, advance } = make(ask);
    await h.check();
    advance(59_000);
    await h.check();
    await h.check();
    expect(ask).toHaveBeenCalledTimes(1);
    advance(1_000);
    await h.check();
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("a failure is cached too (a hammering client cannot cause a call per request)", async () => {
    const ask = vi.fn().mockRejectedValue(new Error("down"));
    const { h } = make(ask);
    await h.check();
    await h.check();
    expect(ask).toHaveBeenCalledTimes(1);
  });

  it("concurrent requests share one in-flight call", async () => {
    let release!: () => void;
    const ask = vi.fn().mockImplementation(() => new Promise((r) => (release = () => r(answer))));
    const { h } = make(ask);
    const all = Promise.all([h.check(), h.check(), h.check()]);
    await Promise.resolve();
    release();
    const results = await all;
    expect(ask).toHaveBeenCalledTimes(1);
    expect(results.every((r) => r.ok)).toBe(true);
  });
});
