import { describe, it, expect, vi } from "vitest";
import { askSearch, isSearchTimeout, parseBlockEvents, parseDoneEvent, SearchTimeoutError } from "./search-client";
import { SEARCH_RICH_TIMEOUT_MS } from "./config";

const sse = (...events: object[]) => events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join("");

describe("parseDoneEvent", () => {
  it("takes the final answer and ignores cards and tokens", () => {
    const body = sse({ type: "ui_block", block: {} }, { type: "token", data: "Hi" }, { type: "done", answer: " The UK is great. ", needs_human: false, needs_human_reason: null });
    expect(parseDoneEvent(body)).toEqual({ answer: "The UK is great.", needsHuman: false, reason: null });
  });
  it("reads the hand-off signal and its reason", () => {
    expect(parseDoneEvent(sse({ type: "done", answer: "x", needs_human: true, needs_human_reason: "asked_for_person" }))).toMatchObject({ needsHuman: true, reason: "asked_for_person" });
    expect(parseDoneEvent(sse({ type: "done", answer: "x", needs_human: true }))).toMatchObject({ needsHuman: true, reason: "out_of_knowledge" });
  });
  it("is null when the stream never finished, and survives junk lines", () => {
    expect(parseDoneEvent(sse({ type: "token", data: "Hi" }))).toBeNull();
    expect(parseDoneEvent("data: {not json\n\n" + sse({ type: "done", answer: "ok" }))).toMatchObject({ answer: "ok", needsHuman: false });
  });
});

describe("askSearch", () => {
  const input = { url: "https://api.example.com", key: "secret", siteId: "admizz-edu", sessionId: "conv-1", question: "Study in the UK" };

  it("posts to the stream endpoint with the server key, the site, the chat as session, the text channel and NO origin", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(sse({ type: "done", answer: "Yes", needs_human: false }), { status: 200 }));
    const out = await askSearch({ ...input, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(out.answer).toBe("Yes");
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.example.com/api/v1/query/stream");
    expect(init.headers).toMatchObject({ "X-EdgeX-Key": "secret" });
    expect(Object.keys(init.headers).map((k) => k.toLowerCase())).not.toContain("origin");
    expect(JSON.parse(init.body)).toEqual({ site_id: "admizz-edu", session_id: "conv-1", question: "Study in the UK", channel: "text" });
  });
  it("throws on an error status or an unfinished stream (so nothing is sent to the visitor)", async () => {
    await expect(askSearch({ ...input, fetchImpl: vi.fn().mockResolvedValue(new Response("no", { status: 429 })) as unknown as typeof fetch })).rejects.toThrow("429");
    await expect(askSearch({ ...input, fetchImpl: vi.fn().mockResolvedValue(new Response(sse({ type: "token", data: "x" }), { status: 200 })) as unknown as typeof fetch })).rejects.toThrow("without a final answer");
  });
});

describe("parseBlockEvents", () => {
  it("collects every ui_block event's block in order, ignoring tokens, junk and partial lines", () => {
    const body = sse({ type: "token", data: "Hi" }, { type: "ui_block", block: { type: "course_results", n: 1 } }, { type: "ui_block", block: { type: "quick_chips", n: 2 } }, { type: "done", answer: "x" })
      + "data: {not json\n\ndata: {\"type\":\"ui_block\",\"block\":{\"type\":\"cut";
    expect(parseBlockEvents(body)).toEqual([{ type: "course_results", n: 1 }, { type: "quick_chips", n: 2 }]);
  });
  it("skips a ui_block event with no usable block", () => {
    expect(parseBlockEvents(sse({ type: "ui_block" }, { type: "ui_block", block: "text" }, { type: "ui_block", block: [1] }))).toEqual([]);
  });
  it("is empty when there are none", () => {
    expect(parseBlockEvents(sse({ type: "done", answer: "x" }))).toEqual([]);
  });
});

describe("askSearch in rich mode", () => {
  const input = { url: "https://api.example.com", key: "secret", siteId: "admizz-edu", sessionId: "conv-1", question: "MBA in the UK" };
  const body = sse({ type: "ui_block", block: { type: "course_results" } }, { type: "done", answer: "Here are some.", needs_human: false, needs_human_reason: null });

  it("asks on the edgex_rich channel with the rich time limit and returns the blocks plus the final event", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(body, { status: 200 }));
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const out = await askSearch({ ...input, rich: true, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(out).toEqual({ answer: "Here are some.", needsHuman: false, reason: null, blocks: [{ type: "course_results" }] });
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).channel).toBe("edgex_rich");
    expect(timeout).toHaveBeenCalledWith(SEARCH_RICH_TIMEOUT_MS);
    timeout.mockRestore();
  });
  it("text mode ignores cards and returns no blocks, on the text channel", async () => {
    const fetchImpl = vi.fn().mockResolvedValue(new Response(body, { status: 200 }));
    const out = await askSearch({ ...input, fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(out.blocks).toEqual([]);
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).channel).toBe("text");
  });
  it("keeps the hand-off signal in rich mode, and throws when the stream has blocks but no done", async () => {
    const handoff = sse({ type: "done", answer: "x", needs_human: true, needs_human_reason: "asked_for_person" });
    expect(await askSearch({ ...input, rich: true, fetchImpl: vi.fn().mockResolvedValue(new Response(handoff, { status: 200 })) as unknown as typeof fetch })).toMatchObject({ needsHuman: true, reason: "asked_for_person" });
    await expect(askSearch({ ...input, rich: true, fetchImpl: vi.fn().mockResolvedValue(new Response(sse({ type: "ui_block", block: { type: "course_results" } }), { status: 200 })) as unknown as typeof fetch })).rejects.toThrow("without a final answer");
  });
});

describe("askSearch: a timeout is told apart from a fast failure", () => {
  const input = { url: "https://api.example.com", key: "secret", siteId: "admizz-edu", sessionId: "conv-1", question: "Study in the UK" };

  it("a TimeoutError / AbortError from fetch becomes SearchTimeoutError", async () => {
    for (const name of ["TimeoutError", "AbortError"]) {
      const fetchImpl = vi.fn().mockRejectedValue(Object.assign(new Error("aborted"), { name }));
      const err = await askSearch({ ...input, timeoutMs: 1234, fetchImpl: fetchImpl as unknown as typeof fetch }).catch((e) => e);
      expect(isSearchTimeout(err)).toBe(true);
      expect(err).toBeInstanceOf(SearchTimeoutError);
      expect(err.timeoutMs).toBe(1234);
    }
  });
  it("running out of time while READING the stream is also a timeout", async () => {
    const res = { ok: true, status: 200, text: () => Promise.reject(Object.assign(new Error("aborted"), { name: "TimeoutError" })) };
    const err = await askSearch({ ...input, fetchImpl: vi.fn().mockResolvedValue(res) as unknown as typeof fetch }).catch((e) => e);
    expect(isSearchTimeout(err)).toBe(true);
  });
  it("an HTTP error, a connection error and a stream with no final answer are fast failures, not timeouts", async () => {
    const http = await askSearch({ ...input, fetchImpl: vi.fn().mockResolvedValue(new Response("x", { status: 502 })) as unknown as typeof fetch }).catch((e) => e);
    const conn = await askSearch({ ...input, fetchImpl: vi.fn().mockRejectedValue(new TypeError("fetch failed")) as unknown as typeof fetch }).catch((e) => e);
    const bad = await askSearch({ ...input, fetchImpl: vi.fn().mockResolvedValue(new Response(sse({ type: "token", data: "Hi" }), { status: 200 })) as unknown as typeof fetch }).catch((e) => e);
    for (const err of [http, conn, bad]) {
      expect(err).toBeInstanceOf(Error);
      expect(isSearchTimeout(err)).toBe(false);
    }
  });
});

