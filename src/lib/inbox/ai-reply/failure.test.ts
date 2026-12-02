import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() } }));

import { logger } from "@/lib/logger";
import { decideFailureMessage, handleAiFailure, runFailureMessage, type FailureDeps } from "./failure";
import { AI_FAILED_MESSAGE } from "./config";
import { createAiReplyScheduler } from "./scheduler";
import type { AiReplyResult, ChatState } from "./run";
import { pinInsideOfficeHours } from "./office-hours-fixture";

const state = (over: Partial<ChatState> = {}): ChatState => ({
  channelMeta: { website_chat_ai: { enabled: true, siteId: "admizz-test" } },
  tenant: { ai_enabled: true, industry_id: "education_consultancy" },
  conversation: { provider: "chatwoot", status: "open", ai_autonomy: "autonomous", assignee_type: "unassigned", assigned_to_user_id: null },
  lastAuthorType: "customer",
  lastMessageId: "m1",
  lines: [{ author_type: "customer", content_text: "hello" }],
  ...over,
});
function deps(over: Partial<FailureDeps> = {}, st: ChatState | null = state()): FailureDeps {
  return {
    loadState: vi.fn().mockResolvedValue(st),
    stillUnowned: vi.fn().mockResolvedValue(true),
    sendAi: vi.fn().mockResolvedValue({ status: "sent" }),
    markAiFailed: vi.fn().mockResolvedValue(undefined),
    ...over,
  };
}
const ev = { tenantId: "t1", conversationId: "c1" };
beforeEach(() => vi.clearAllMocks());

describe("decideFailureMessage", () => {
  it("sends for an open, unowned website chat whose newest message is the visitor's", () => {
    expect(decideFailureMessage(state())).toEqual({ send: true });
  });
  it("sends even though the AI is on and the chat was handed to AI-autonomy (this is the AI-on failure path)", () => {
    expect(decideFailureMessage(state({ conversation: { ...state().conversation, ai_autonomy: "autonomous" } }))).toEqual({ send: true });
  });
  it.each([
    ["wrong_industry", state({ tenant: { ai_enabled: true, industry_id: "it_agency" } })],
    ["not_website_chat", state({ conversation: { ...state().conversation, provider: "email" } })],
    ["not_open", state({ conversation: { ...state().conversation, status: "resolved" } })],
    ["human_owns_chat", state({ conversation: { ...state().conversation, assignee_type: "human", assigned_to_user_id: "u1" } })],
    ["visitor_not_last", state({ lastAuthorType: "ai_agent" })],
  ])("skips: %s", (reason, st) => {
    expect(decideFailureMessage(st)).toEqual({ send: false, reason });
  });
});

describe("runFailureMessage (never silent)", () => {
  pinInsideOfficeHours(); // the message depends on office hours: these tests expect the inside-hours wording
  it.each(["search_timeout", "search_error", "empty_answer", "send_failed", "error"])("sends ONE sorry message for the failure reason %s and records it", async (reason) => {
    const d = deps();
    expect(await runFailureMessage(ev, d, reason)).toMatchObject({ done: "sent" });
    expect(d.sendAi).toHaveBeenCalledTimes(1);
    expect(d.sendAi).toHaveBeenCalledWith({ ...ev, text: AI_FAILED_MESSAGE, kind: "failure", reason: null, siteId: "admizz-test" });
    expect(d.markAiFailed).toHaveBeenCalledWith({ ...ev, reason });
  });

  it("the message is the agreed one-liner", () => {
    expect(AI_FAILED_MESSAGE).toBe("Sorry for the wait. A counsellor will reply here shortly.");
  });

  it("sends again on a SECOND failure in the same chat (unlike the once-per-chat holding message)", async () => {
    const d = deps();
    await runFailureMessage(ev, d, "search_timeout");
    await runFailureMessage(ev, d, "search_timeout");     // the visitor wrote again and the AI failed again: the state still says visitor-last
    expect(d.sendAi).toHaveBeenCalledTimes(2);
  });

  it("sends nothing when a reply already follows the visitor's message (one per turn)", async () => {
    const d = deps({}, state({ lastAuthorType: "ai_agent" }));
    expect(await runFailureMessage(ev, d, "search_error")).toEqual({ done: "skipped", reason: "visitor_not_last" });
    expect(d.sendAi).not.toHaveBeenCalled();
    expect(d.markAiFailed).not.toHaveBeenCalled();
  });

  it("never posts into a chat a counsellor owns, nor one taken in the last moment", async () => {
    const owned = deps({}, state({ conversation: { ...state().conversation, assignee_type: "human", assigned_to_user_id: "u1" } }));
    expect(await runFailureMessage(ev, owned, "search_error")).toMatchObject({ done: "skipped", reason: "human_owns_chat" });
    expect(owned.sendAi).not.toHaveBeenCalled();
    const taken = deps({ stillUnowned: vi.fn().mockResolvedValue(false) });
    expect(await runFailureMessage(ev, taken, "search_error")).toMatchObject({ done: "skipped", reason: "taken_while_sending" });
    expect(taken.sendAi).not.toHaveBeenCalled();
    expect(taken.markAiFailed).not.toHaveBeenCalled();
  });

  it("still tells the team when the message could not be sent (a failed or thrown send)", async () => {
    for (const sendAi of [vi.fn().mockResolvedValue({ status: "failed" }), vi.fn().mockRejectedValue(new Error("chatwoot down"))]) {
      const d = deps({ sendAi });
      expect(await runFailureMessage(ev, d, "search_timeout")).toMatchObject({ done: "skipped", reason: "send_failed" });
      expect(d.markAiFailed).toHaveBeenCalledWith({ ...ev, reason: "search_timeout" });
    }
  });

  it("a failing flag never fails the turn", async () => {
    const d = deps({ markAiFailed: vi.fn().mockRejectedValue(new Error("db")) });
    expect(await runFailureMessage(ev, d, "search_timeout")).toMatchObject({ done: "sent" });
  });

  it("the deps have no way to turn the AI off: the AI stays on for the next message", () => {
    const d = deps();
    expect(Object.keys(d).sort()).toEqual(["loadState", "markAiFailed", "sendAi", "stillUnowned"]);
  });
});

describe("handleAiFailure", () => {
  it("never throws and logs a skip with its reason (no visitor words)", async () => {
    const d = deps({}, state({ lastAuthorType: "ai_agent" }));
    expect(await handleAiFailure(ev, () => d, "search_error")).toEqual({ sendMs: null });
    expect(logger.info).toHaveBeenCalledWith({ conversationId: "c1", failure: "search_error", skip: "visitor_not_last" }, "AI failure message skipped");
    expect(await handleAiFailure(ev, () => { throw new Error("boom"); }, "search_error")).toEqual({ sendMs: null });
  });
});

describe("scheduler: every failure kind ends with the visitor getting a message", () => {
  it.each([
    [{ done: "skipped", reason: "search_failed", detail: "search_timeout" }, "search_timeout"],
    [{ done: "skipped", reason: "search_failed", detail: "search_error" }, "search_error"],
    [{ done: "skipped", reason: "empty_answer" }, "empty_answer"],
    [{ done: "skipped", reason: "send_failed" }, "send_failed"],
  ] as [AiReplyResult, string][])("run result %j -> one failure message (%s)", async (result, code) => {
    vi.useFakeTimers();
    const d = deps();
    const s = createAiReplyScheduler({ run: vi.fn().mockResolvedValue(result), debounceMs: 10, onAiFailed: (e, reason) => handleAiFailure(e, () => d, reason) });
    s.schedule(ev);
    await vi.advanceTimersByTimeAsync(10);
    expect(d.sendAi).toHaveBeenCalledTimes(1);
    expect(d.markAiFailed).toHaveBeenCalledWith({ ...ev, reason: code });
    vi.useRealTimers();
  });

  it("a thrown run error also gets the message, and a deliberate skip (counsellor took over) does not", async () => {
    vi.useFakeTimers();
    const d = deps();
    const onAiFailed = (e: typeof ev, reason: string) => handleAiFailure(e, () => d, reason);
    const thrown = createAiReplyScheduler({ run: vi.fn().mockRejectedValue(new Error("429")), debounceMs: 10, onAiFailed });
    thrown.schedule(ev);
    await vi.advanceTimersByTimeAsync(10);
    expect(d.sendAi).toHaveBeenCalledTimes(1);
    const quiet = deps();
    const skipped = createAiReplyScheduler({ run: vi.fn().mockResolvedValue({ done: "skipped", reason: "taken_while_thinking" }), debounceMs: 10, onAiFailed: (e, r) => handleAiFailure(e, () => quiet, r) });
    skipped.schedule(ev);
    await vi.advanceTimersByTimeAsync(10);
    expect(quiet.sendAi).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
