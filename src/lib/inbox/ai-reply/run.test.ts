import { describe, it, expect, vi } from "vitest";
import { aiFailedReason, runAiReply, type AiReplyDeps, type ChatState } from "./run";
import { HANDOFF_MESSAGE } from "./config";
import { SearchTimeoutError } from "./search-client";
import { pinInsideOfficeHours } from "./office-hours-fixture";

pinInsideOfficeHours(); // the messages depend on office hours: these tests expect the inside-hours wording

const state = (over: Partial<ChatState> = {}): ChatState => ({
  channelMeta: { website_chat_ai: { enabled: true, siteId: "admizz-edu" } },
  tenant: { ai_enabled: true, industry_id: "education_consultancy" },
  conversation: { provider: "chatwoot", status: "open", ai_autonomy: "autonomous", assignee_type: "unassigned", assigned_to_user_id: null },
  lastAuthorType: "customer",
  lastMessageId: "m1",
  lines: [{ author_type: "customer", content_text: "Study in the UK" }],
  ...over,
});

function deps(over: Partial<AiReplyDeps> = {}, st: ChatState | null = state()): AiReplyDeps & { calls: Record<string, ReturnType<typeof vi.fn>> } {
  const d = {
    env: { url: "https://api.example.com", key: "k" },
    loadState: vi.fn().mockResolvedValue(st),
    latestMessageId: vi.fn().mockResolvedValue("m1"),
    stillUnowned: vi.fn().mockResolvedValue(true),
    ask: vi.fn().mockResolvedValue({ answer: "The UK has great universities.", needsHuman: false, reason: null }),
    sendAi: vi.fn().mockResolvedValue({ status: "sent" }),
    markHandoff: vi.fn().mockResolvedValue(undefined),
    ...over,
  };
  return { ...d, calls: d as unknown as Record<string, ReturnType<typeof vi.fn>> };
}
const ev = { tenantId: "t1", conversationId: "c1" };

describe("runAiReply", () => {
  it("asks the AI with the chat as the session and sends its answer as an AI message", async () => {
    const d = deps();
    expect(await runAiReply(ev, d)).toMatchObject({ done: "answered" });
    expect(d.ask).toHaveBeenCalledWith({ url: "https://api.example.com", key: "k", siteId: "admizz-edu", sessionId: "c1", question: "Study in the UK" });
    expect(d.sendAi).toHaveBeenCalledWith(expect.objectContaining({ tenantId: "t1", conversationId: "c1", text: "The UK has great universities.", kind: "answer" }));
    expect(d.markHandoff).not.toHaveBeenCalled();
  });

  it("the counselor row's message always hands over, without asking the AI (EDGEX-280)", async () => {
    const d = deps({}, state({ lines: [{ author_type: "customer", content_text: "I'd like to talk to a counselor" }] }));
    expect(await runAiReply(ev, d)).toMatchObject({ done: "handed_over", reason: "asked_for_person" });
    expect(d.ask).not.toHaveBeenCalled();
    expect(d.markHandoff).toHaveBeenCalledWith(expect.objectContaining({ reason: "asked_for_person" }));
  });

  it("a hand-off asks only for the details the chat is missing, once, under the hand-off message", async () => {
    const needsHuman = { answer: "x", needsHuman: true, reason: "asked_for_person" as const };
    const unknown = deps({ ask: vi.fn().mockResolvedValue(needsHuman) });
    await runAiReply(ev, unknown);
    expect(unknown.sendAi).toHaveBeenCalledWith(expect.objectContaining({ kind: "handoff", ask: "name_phone" }));
    const known = deps(
      { ask: vi.fn().mockResolvedValue(needsHuman) },
      state({ conversation: { provider: "chatwoot", status: "open", ai_autonomy: "autonomous", assignee_type: "unassigned", assigned_to_user_id: null, contact_display_name: "Sita", contact_phone: "+9779800000000" } })
    );
    await runAiReply(ev, known);
    expect(known.sendAi).toHaveBeenCalledWith(expect.not.objectContaining({ ask: expect.anything() }));
  });

  it("sends nothing (and does not even ask the AI) when a rule says skip", async () => {
    for (const st of [
      state({ tenant: { ai_enabled: false, industry_id: "education_consultancy" } }),
      state({ conversation: { provider: "chatwoot", status: "open", ai_autonomy: "autonomous", assignee_type: "human", assigned_to_user_id: "u1" } }),
      state({ conversation: { provider: "chatwoot", status: "open", ai_autonomy: "off", assignee_type: "unassigned", assigned_to_user_id: null } }),
      state({ lastAuthorType: "ai_agent" }),
      state({ channelMeta: {} }),
    ]) {
      const d = deps({}, st);
      expect((await runAiReply(ev, d)).done).toBe("skipped");
      expect(d.ask).not.toHaveBeenCalled();
      expect(d.sendAi).not.toHaveBeenCalled();
    }
  });

  it("is off when the server settings are missing", async () => {
    const d = deps({ env: null });
    expect(await runAiReply(ev, d)).toMatchObject({ done: "skipped", reason: "server_disabled" });
    expect(d.ask).not.toHaveBeenCalled();
  });

  it("skips when the chat is gone, or the visitor said nothing new", async () => {
    expect((await runAiReply(ev, deps({}, null))).done).toBe("skipped");
    expect(await runAiReply(ev, deps({}, state({ lines: [{ author_type: "customer", content_text: " " }] })))).toMatchObject({ done: "skipped", reason: "no_question" });
  });

  it("when the AI cannot be reached, sends nothing and the chat waits for a person", async () => {
    const d = deps({ ask: vi.fn().mockRejectedValue(new Error("timeout")) });
    expect(await runAiReply(ev, d)).toMatchObject({ done: "skipped", reason: "search_failed" });
    expect(d.sendAi).not.toHaveBeenCalled();
    expect(d.markHandoff).not.toHaveBeenCalled();
  });

  it("drops the answer if a counselor accepted while the AI was thinking", async () => {
    const d = deps({ stillUnowned: vi.fn().mockResolvedValue(false) });
    expect(await runAiReply(ev, d)).toMatchObject({ done: "skipped", reason: "taken_while_thinking" });
    expect(d.sendAi).not.toHaveBeenCalled();
  });

  it("drops the answer when the visitor wrote again while the AI was thinking (the burst is answered in one go next time)", async () => {
    const d = deps({ latestMessageId: vi.fn().mockResolvedValue("m2") });
    expect(await runAiReply(ev, d)).toMatchObject({ done: "skipped", reason: "newer_message" });
    expect(d.sendAi).not.toHaveBeenCalled();
    expect(d.markHandoff).not.toHaveBeenCalled();
  });

  it("an empty answer sends nothing", async () => {
    const d = deps({ ask: vi.fn().mockResolvedValue({ answer: "", needsHuman: false, reason: null }) });
    expect(await runAiReply(ev, d)).toMatchObject({ done: "skipped", reason: "empty_answer" });
    expect(d.sendAi).not.toHaveBeenCalled();
  });

  it("a failed send is reported, not counted as answered", async () => {
    const d = deps({ sendAi: vi.fn().mockResolvedValue({ status: "failed" }) });
    expect(await runAiReply(ev, d)).toMatchObject({ done: "skipped", reason: "send_failed" });
  });

  describe("hand-off", () => {
    const needsHuman = { answer: "I don't have that detail yet.", needsHuman: true, reason: "out_of_knowledge" as const };

    it("tells the visitor a counselor will reply (not the AI's own words) and flags the chat", async () => {
      const d = deps({ ask: vi.fn().mockResolvedValue(needsHuman) });
      expect(await runAiReply(ev, d)).toMatchObject({ done: "handed_over", reason: "out_of_knowledge" });
      expect(d.sendAi).toHaveBeenCalledTimes(1);
      expect(d.sendAi).toHaveBeenCalledWith(expect.objectContaining({ text: HANDOFF_MESSAGE, kind: "handoff", reason: "out_of_knowledge" }));
      expect(d.markHandoff).toHaveBeenCalledWith({ tenantId: "t1", conversationId: "c1", reason: "out_of_knowledge" });
    });

    it("keeps the reason when the visitor asked for a person", async () => {
      const d = deps({ ask: vi.fn().mockResolvedValue({ ...needsHuman, reason: "asked_for_person" }) });
      expect(await runAiReply(ev, d)).toMatchObject({ done: "handed_over", reason: "asked_for_person" });
    });

    it("still flags the chat when the hand-off message could not be sent, so the team sees it", async () => {
      const d = deps({ ask: vi.fn().mockResolvedValue(needsHuman), sendAi: vi.fn().mockRejectedValue(new Error("chatwoot down")) });
      expect(await runAiReply(ev, d)).toMatchObject({ done: "handed_over", reason: "out_of_knowledge" });
      expect(d.markHandoff).toHaveBeenCalled();
    });

    it("does not hand over a chat a counselor accepted meanwhile", async () => {
      const d = deps({ ask: vi.fn().mockResolvedValue(needsHuman), stillUnowned: vi.fn().mockResolvedValue(false) });
      expect(await runAiReply(ev, d)).toMatchObject({ done: "skipped", reason: "taken_while_thinking" });
      expect(d.sendAi).not.toHaveBeenCalled();
      expect(d.markHandoff).not.toHaveBeenCalled();
    });
  });

  describe("rich mode", () => {
    const cards = [{ type: "course_results", fallback_text: "2 matching courses", data: { items: [{ name: "MBA" }] } }, { type: "cost_table", fallback_text: "dropped", data: {} }];
    const richAnswer = { answer: "Here you go.", needsHuman: false, reason: null, blocks: cards };
    const rich = (over: Partial<AiReplyDeps> = {}) => deps({ rich: true, richTimeoutMs: 9_000, ask: vi.fn().mockResolvedValue(richAnswer), ...over });

    it("asks rich with the rich time limit, stores plain text (answer + card fallback) and passes the shrunk cards only to the sender", async () => {
      const d = rich();
      expect(await runAiReply(ev, d)).toMatchObject({ done: "answered" });
      expect(d.ask).toHaveBeenCalledTimes(1);
      expect(d.ask).toHaveBeenCalledWith({ url: "https://api.example.com", key: "k", siteId: "admizz-edu", sessionId: "c1", question: "Study in the UK", rich: true, timeoutMs: 9_000 });
      const sent = (d.sendAi as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(sent.text).toBe("Here you go.\n\n2 matching courses");
      expect(sent.richBlocks).toEqual([{ type: "course_results", items: [{ name: "MBA" }], actions: [] }]);
      expect(sent.richText).toBe("Here you go.");
    });

    it("sends no richBlocks when there are no kept cards", async () => {
      const d = rich({ ask: vi.fn().mockResolvedValue({ ...richAnswer, blocks: [] }) });
      await runAiReply(ev, d);
      const sent = (d.sendAi as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(sent.text).toBe("Here you go.");
      expect("richBlocks" in sent).toBe(false);
    });

    it("when the rich ask fails, asks once more as plain text (the old call shape) and sends that", async () => {
      const ask = vi.fn().mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce({ answer: "Plain answer.", needsHuman: false, reason: null, blocks: [] });
      const d = rich({ ask });
      expect(await runAiReply(ev, d)).toMatchObject({ done: "answered" });
      expect(ask).toHaveBeenCalledTimes(2);
      expect(ask.mock.calls[1][0]).toEqual({ url: "https://api.example.com", key: "k", siteId: "admizz-edu", sessionId: "c1", question: "Study in the UK" });
      expect((d.sendAi as ReturnType<typeof vi.fn>).mock.calls[0][0]).toMatchObject({ text: "Plain answer." });
    });

    it("when both asks fail fast, sends nothing itself and reports search_error (the caller sends the sorry-for-the-wait reply)", async () => {
      const d = rich({ ask: vi.fn().mockRejectedValue(new Error("down")) });
      expect(await runAiReply(ev, d)).toMatchObject({ done: "skipped", reason: "search_failed" });
      expect(d.ask).toHaveBeenCalledTimes(2);
      expect(d.sendAi).not.toHaveBeenCalled();
    });

    it("hands over exactly as in text mode, with no cards sent", async () => {
      const d = rich({ ask: vi.fn().mockResolvedValue({ answer: "x", needsHuman: true, reason: "asked_for_person", blocks: cards }) });
      expect(await runAiReply(ev, d)).toMatchObject({ done: "handed_over", reason: "asked_for_person" });
      const sent = (d.sendAi as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(sent).toMatchObject({ text: HANDOFF_MESSAGE, kind: "handoff" });
      expect("richBlocks" in sent).toBe(false);
      expect(d.markHandoff).toHaveBeenCalled();
    });

    it("keeps the newer-message and taken-while-thinking drops", async () => {
      expect(await runAiReply(ev, rich({ latestMessageId: vi.fn().mockResolvedValue("m2") }))).toMatchObject({ done: "skipped", reason: "newer_message" });
      expect(await runAiReply(ev, rich({ stillUnowned: vi.fn().mockResolvedValue(false) }))).toMatchObject({ done: "skipped", reason: "taken_while_thinking" });
    });

    it("an answer with no text and no usable cards sends nothing", async () => {
      expect(await runAiReply(ev, rich({ ask: vi.fn().mockResolvedValue({ answer: "", needsHuman: false, reason: null, blocks: [{ type: "cost_table", data: {} }] }) }))).toMatchObject({ done: "skipped", reason: "empty_answer" });
    });

    it("text mode (rich off) ignores any blocks and never sends richBlocks", async () => {
      const d = deps({ ask: vi.fn().mockResolvedValue(richAnswer) });
      await runAiReply(ev, d);
      const sent = (d.sendAi as ReturnType<typeof vi.fn>).mock.calls[0][0];
      expect(sent.text).toBe("Here you go.");
      expect("richBlocks" in sent).toBe(false);
    });
  });
});

describe("runAiReply: timeouts that can win, and what a failure reports", () => {
  const richDeps = (over: Partial<AiReplyDeps> = {}) => deps({ rich: true, richTimeoutMs: 12_000, ...over });

  it("after a rich TIMEOUT there is no text retry: one ask, then search_timeout for the failure message", async () => {
    const d = richDeps({ ask: vi.fn().mockRejectedValue(new SearchTimeoutError(12_000)) });
    expect(await runAiReply(ev, d)).toMatchObject({ done: "skipped", reason: "search_failed", detail: "search_timeout" });
    expect(d.ask).toHaveBeenCalledTimes(1);
    expect(d.sendAi).not.toHaveBeenCalled();
  });

  it("after a FAST rich failure (HTTP / connection / bad stream) it retries once as text and sends that answer", async () => {
    const ask = vi.fn().mockRejectedValueOnce(new Error("zunkiree-search answered 502")).mockResolvedValueOnce({ answer: "Plain answer.", needsHuman: false, reason: null, blocks: [] });
    const d = richDeps({ ask });
    expect(await runAiReply(ev, d)).toMatchObject({ done: "answered" });
    expect(ask).toHaveBeenCalledTimes(2);
    expect(ask.mock.calls[0][0]).toMatchObject({ rich: true, timeoutMs: 12_000 });
    expect(ask.mock.calls[1][0].rich).toBeUndefined();
  });

  it("a fast rich failure followed by a text failure reports search_error; a text timeout reports search_timeout", async () => {
    expect(await runAiReply(ev, richDeps({ ask: vi.fn().mockRejectedValue(new Error("down")) }))).toMatchObject({ reason: "search_failed", detail: "search_error" });
    const ask = vi.fn().mockRejectedValueOnce(new Error("502")).mockRejectedValueOnce(new SearchTimeoutError(4000));
    expect(await runAiReply(ev, richDeps({ ask }))).toMatchObject({ reason: "search_failed", detail: "search_timeout" });
  });

  it("text-only mode: a timeout is a failure, with no second ask", async () => {
    const d = deps({ ask: vi.fn().mockRejectedValue(new SearchTimeoutError(4000)) });
    expect(await runAiReply(ev, d)).toMatchObject({ reason: "search_failed", detail: "search_timeout" });
    expect(d.ask).toHaveBeenCalledTimes(1);
  });

  it("reports where the time went: the mode, the search time and the send time", async () => {
    const r = await runAiReply(ev, richDeps({ ask: vi.fn().mockResolvedValue({ answer: "Hello!", needsHuman: false, reason: null, blocks: [] }) }));
    expect(r.done).toBe("answered");
    expect(r.timing).toMatchObject({ mode: "rich" });
    expect(typeof r.timing?.searchMs).toBe("number");
    expect(typeof r.timing?.sendMs).toBe("number");
  });

  it("aiFailedReason names only the results where the AI should have answered", () => {
    expect(aiFailedReason({ done: "skipped", reason: "search_failed", detail: "search_timeout" })).toBe("search_timeout");
    expect(aiFailedReason({ done: "skipped", reason: "search_failed" })).toBe("search_error");
    expect(aiFailedReason({ done: "skipped", reason: "empty_answer" })).toBe("empty_answer");
    expect(aiFailedReason({ done: "skipped", reason: "send_failed" })).toBe("send_failed");
    for (const r of ["taken_while_thinking", "newer_message", "human_owns_chat", "no_question"] as const) expect(aiFailedReason({ done: "skipped", reason: r })).toBeNull();
    expect(aiFailedReason({ done: "answered" })).toBeNull();
    expect(aiFailedReason({ done: "handed_over", reason: "out_of_knowledge" })).toBeNull();
  });
});

