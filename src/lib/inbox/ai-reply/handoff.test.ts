import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

import { decideHandoffFollowup, runHandoffFollowup, runProactiveHandoff, type HandoffDeps } from "./handoff";
import { HANDOFF_AI_RESUME_MS, HANDOFF_BUSY_MESSAGE, HANDOFF_WAIT_MESSAGE } from "./config";
import { INSIDE_HOURS, OUTSIDE_HOURS } from "./office-hours-fixture";
import type { ChatState } from "./run";

const HANDED_AT = INSIDE_HOURS;
const iso = (ms: number) => new Date(ms).toISOString();

const state = (over: Partial<ChatState> & { meta?: Record<string, unknown> } = {}): ChatState => {
  const { meta, ...rest } = over;
  return {
    channelMeta: { website_chat_ai: { enabled: true, siteId: "admizz-edu" } },
    tenant: { ai_enabled: true, industry_id: "education_consultancy" },
    conversation: { provider: "chatwoot", status: "open", ai_autonomy: "off", assignee_type: "unassigned", assigned_to_user_id: null },
    conversationMeta: { needs_human: { at: iso(HANDED_AT), reason: "out_of_knowledge" }, ...(meta ?? {}) },
    lastAuthorType: "customer",
    lastMessageId: "m9",
    lines: [
      { author_type: "customer", content_text: "What about visas?", created_at: iso(HANDED_AT - 60_000) },
      { author_type: "ai_agent", content_text: "Passed to counselors", created_at: iso(HANDED_AT) },
      { author_type: "customer", content_text: "Hello? Anyone?", created_at: iso(HANDED_AT + 30_000) },
    ],
    ...rest,
  };
};

const after = (ms: number) => HANDED_AT + ms;

describe("decideHandoffFollowup: under and over 2 minutes", () => {
  it("under 2 minutes: an acknowledgement", () => {
    expect(decideHandoffFollowup(true, state(), after(60_000))).toEqual({ action: "ack" });
    expect(decideHandoffFollowup(true, state(), after(HANDOFF_AI_RESUME_MS - 1))).toEqual({ action: "ack" });
  });
  it("2 minutes or more: the AI resumes", () => {
    expect(decideHandoffFollowup(true, state(), after(HANDOFF_AI_RESUME_MS))).toEqual({ action: "resume" });
    expect(decideHandoffFollowup(true, state(), after(3 * 3_600_000))).toEqual({ action: "resume" });
  });
  it("the resume time is a named constant of 2 minutes", () => {
    expect(HANDOFF_AI_RESUME_MS).toBe(2 * 60_000);
  });
  it("asked-for-a-person hand-offs follow the same rule", () => {
    const s = state({ meta: { needs_human: { at: iso(HANDED_AT), reason: "asked_for_person" } } });
    expect(decideHandoffFollowup(true, s, after(60_000))).toEqual({ action: "ack" });
    expect(decideHandoffFollowup(true, s, after(HANDOFF_AI_RESUME_MS + 1))).toEqual({ action: "resume" });
  });
});

describe("decideHandoffFollowup: the AI stays out", () => {
  it("a counselor replied since the hand-off: nothing, at any time", () => {
    const s = state({ lines: [...state().lines, { author_type: "human_agent", content_text: "Hi, Sita here", created_at: iso(HANDED_AT + 20_000) }] });
    expect(decideHandoffFollowup(true, s, after(60_000))).toEqual({ action: "skip", reason: "human_replied" });
    expect(decideHandoffFollowup(true, s, after(HANDOFF_AI_RESUME_MS * 3))).toEqual({ action: "skip", reason: "human_replied" });
  });
  it("a counselor message from BEFORE the hand-off does not count", () => {
    const s = state({ lines: [{ author_type: "human_agent", content_text: "earlier", created_at: iso(HANDED_AT - 3_600_000) }, ...state().lines] });
    expect(decideHandoffFollowup(true, s, after(60_000))).toEqual({ action: "ack" });
  });
  it("a counselor owns the chat (claimed): not a hand-off case, the existing rules apply", () => {
    const owned = state({ conversation: { provider: "chatwoot", status: "open", ai_autonomy: "off", assignee_type: "human", assigned_to_user_id: "u1" } });
    expect(decideHandoffFollowup(true, owned, after(HANDOFF_AI_RESUME_MS * 2))).toEqual({ action: "not_handed_over" });
  });
  it("no hand-off recorded: the ordinary holding-message rules apply", () => {
    expect(decideHandoffFollowup(true, state({ conversationMeta: {} }), after(HANDOFF_AI_RESUME_MS))).toEqual({ action: "not_handed_over" });
    expect(decideHandoffFollowup(true, state({ conversationMeta: null }), after(HANDOFF_AI_RESUME_MS))).toEqual({ action: "not_handed_over" });
  });
  it("AI is really off (channel switch, tenant switch, server setting): nothing to resume", () => {
    expect(decideHandoffFollowup(true, state({ channelMeta: {} }), after(HANDOFF_AI_RESUME_MS))).toEqual({ action: "not_handed_over" });
    expect(decideHandoffFollowup(true, state({ tenant: { ai_enabled: false, industry_id: "education_consultancy" } }), after(HANDOFF_AI_RESUME_MS))).toEqual({ action: "not_handed_over" });
    expect(decideHandoffFollowup(false, state(), after(HANDOFF_AI_RESUME_MS))).toEqual({ action: "not_handed_over" });
  });
  it("other industries, closed chats, other channels, and a reply already after the visitor: not a hand-off case", () => {
    expect(decideHandoffFollowup(true, state({ tenant: { ai_enabled: true, industry_id: "it_agency" } }), after(1))).toEqual({ action: "not_handed_over" });
    expect(decideHandoffFollowup(true, state({ conversation: { provider: "chatwoot", status: "closed", ai_autonomy: "off", assignee_type: "unassigned", assigned_to_user_id: null } }), after(1))).toEqual({ action: "not_handed_over" });
    expect(decideHandoffFollowup(true, state({ conversation: { provider: "whatsapp", status: "open", ai_autonomy: "off", assignee_type: "unassigned", assigned_to_user_id: null } }), after(1))).toEqual({ action: "not_handed_over" });
    expect(decideHandoffFollowup(true, state({ lastAuthorType: "ai_agent" }), after(1))).toEqual({ action: "not_handed_over" });
  });
  it("AI already on (autonomous): nothing to do here", () => {
    const on = state({ conversation: { provider: "chatwoot", status: "open", ai_autonomy: "autonomous", assignee_type: "unassigned", assigned_to_user_id: null } });
    expect(decideHandoffFollowup(true, on, after(HANDOFF_AI_RESUME_MS))).toEqual({ action: "not_handed_over" });
  });
});

describe("the clock restarts on a new hand-off", () => {
  it("after a resume, a NEW hand-off (newer needs_human.at) starts a fresh 2 minutes", () => {
    const secondAt = HANDED_AT + 20 * 60_000;
    const s = state({
      meta: { ai_resumed_at: iso(HANDED_AT + 11 * 60_000), needs_human: { at: iso(secondAt), reason: "out_of_knowledge" } },
      lines: [{ author_type: "customer", content_text: "again", created_at: iso(secondAt + 1_000) }],
    });
    expect(decideHandoffFollowup(true, s, secondAt + 60_000)).toEqual({ action: "ack" });
    expect(decideHandoffFollowup(true, s, secondAt + HANDOFF_AI_RESUME_MS)).toEqual({ action: "resume" });
  });
  it("if the AI resumed after the hand-off and the chat is off again, somebody switched it off on purpose: leave it", () => {
    const s = state({ meta: { ai_resumed_at: iso(HANDED_AT + 11 * 60_000) } });
    expect(decideHandoffFollowup(true, s, after(HANDOFF_AI_RESUME_MS * 5))).toEqual({ action: "not_handed_over" });
  });
});

function deps(over: Partial<HandoffDeps> = {}, st: ChatState | null = state()): HandoffDeps & { [k: string]: ReturnType<typeof vi.fn> } {
  return {
    serverEnabled: true,
    loadState: vi.fn().mockResolvedValue(st),
    stillUnowned: vi.fn().mockResolvedValue(true),
    sendAi: vi.fn().mockResolvedValue({ status: "sent" }),
    claimWait: vi.fn().mockResolvedValue(true),
    releaseWait: vi.fn().mockResolvedValue(undefined),
    resumeAi: vi.fn().mockResolvedValue(true),
    createCallbackTask: vi.fn().mockResolvedValue({ status: "created", taskId: "task-1", assigneeId: null }),
    ...over,
  } as never;
}
const ev = { tenantId: "t1", conversationId: "c1" };

describe("runHandoffFollowup", () => {
  beforeEach(() => vi.clearAllMocks());

  it("under 2 minutes: sends the wait message as an AI message and does not touch ai_autonomy", async () => {
    const d = deps();
    expect(await runHandoffFollowup(ev, d, after(60_000))).toEqual({ done: "ack_sent" });
    expect(d.sendAi).toHaveBeenCalledWith({ ...ev, text: HANDOFF_WAIT_MESSAGE, kind: "handoff_wait", reason: null, siteId: "admizz-edu" });
    expect(d.resumeAi).not.toHaveBeenCalled();
  });
  it("outside office hours the wait message says when a counselor will reply", async () => {
    // the hand-off happened 90 seconds before 22:45 Nepal time
    const night = OUTSIDE_HOURS;
    const s = state({ meta: { needs_human: { at: iso(night - 90_000), reason: "out_of_knowledge" } } });
    const dn = deps({}, s);
    await runHandoffFollowup(ev, dn, night);
    expect(vi.mocked(dn.sendAi).mock.calls[0][0].text).toBe("Your chat is with our team. We're closed now. A counselor will reply from 10:00 AM tomorrow (Nepal time).");
  });
  it("at most one wait message per window: a second visitor message gets nothing", async () => {
    const d = deps({ claimWait: vi.fn().mockResolvedValue(false) });
    expect(await runHandoffFollowup(ev, d, after(90_000))).toEqual({ done: "skipped", reason: "recent_ack" });
    expect(d.sendAi).not.toHaveBeenCalled();
  });
  it("2 minutes or more: resumes the AI, tells the visitor the team is busy (asking for WhatsApp, as there is no phone), and creates the callback task", async () => {
    const d = deps();
    expect(await runHandoffFollowup(ev, d, after(HANDOFF_AI_RESUME_MS))).toEqual({ done: "resumed" });
    expect(d.resumeAi).toHaveBeenCalledWith("t1", "c1", after(HANDOFF_AI_RESUME_MS));
    expect(d.sendAi).toHaveBeenCalledTimes(1);
    expect(d.sendAi).toHaveBeenCalledWith({ ...ev, text: HANDOFF_BUSY_MESSAGE, kind: "busy", reason: null, siteId: "admizz-edu", ask: "whatsapp" });
    expect(d.createCallbackTask).toHaveBeenCalledWith({ ...ev, channelMeta: state().channelMeta, now: after(HANDOFF_AI_RESUME_MS) });
  });
  it("the busy message names the exact agreed words", () => {
    expect(HANDOFF_BUSY_MESSAGE).toBe("All our counselors are busy right now. We'll call you back, so please keep your phone ready.");
  });
  it("the busy message asks for WhatsApp ONLY when there is no phone", async () => {
    const withPhone = state();
    withPhone.conversation = { ...withPhone.conversation, contact_phone: "+9779800000000" };
    const d = deps({}, withPhone);
    await runHandoffFollowup(ev, d, after(HANDOFF_AI_RESUME_MS));
    expect(vi.mocked(d.sendAi).mock.calls[0][0]).not.toHaveProperty("ask");
    const blank = state();
    blank.conversation = { ...blank.conversation, contact_phone: "  " };
    const d2 = deps({}, blank);
    await runHandoffFollowup(ev, d2, after(HANDOFF_AI_RESUME_MS));
    expect(vi.mocked(d2.sendAi).mock.calls[0][0]).toHaveProperty("ask", "whatsapp");
  });
  it("outside office hours the busy message is the closed wording with the reply time", async () => {
    const night = OUTSIDE_HOURS;
    const s = state({ meta: { needs_human: { at: iso(night - 3 * 60_000), reason: "out_of_knowledge" } } });
    const dn = deps({}, s);
    await runHandoffFollowup(ev, dn, night);
    expect(vi.mocked(dn.sendAi).mock.calls[0][0].text).toBe("We're closed now. We'll call you back from 10:00 AM tomorrow (Nepal time), so please keep your phone ready.");
  });
  it("only the caller that wins the resume sends the busy message and creates the task (once per hand-off)", async () => {
    const lost = deps({ resumeAi: vi.fn().mockResolvedValue(false) });
    expect(await runHandoffFollowup(ev, lost, after(HANDOFF_AI_RESUME_MS))).toEqual({ done: "skipped", reason: "taken_while_sending" });
    expect(lost.sendAi).not.toHaveBeenCalled();
    expect(lost.createCallbackTask).not.toHaveBeenCalled();
  });
  it("a failed busy message or a failed task never stops the AI from resuming", async () => {
    const d = deps({ sendAi: vi.fn().mockRejectedValue(new Error("send down")), createCallbackTask: vi.fn().mockRejectedValue(new Error("db down")) });
    expect(await runHandoffFollowup(ev, d, after(HANDOFF_AI_RESUME_MS))).toEqual({ done: "resumed" });
    expect(d.createCallbackTask).toHaveBeenCalled(); // the task is still tried when the message failed
  });
  it("a chat taken by a counselor at the last moment: nothing is sent or resumed", async () => {
    const d = deps({ stillUnowned: vi.fn().mockResolvedValue(false) });
    expect(await runHandoffFollowup(ev, d, after(60_000))).toEqual({ done: "skipped", reason: "taken_while_sending" });
    expect(d.sendAi).not.toHaveBeenCalled();
    expect(d.releaseWait).toHaveBeenCalled();
    const d2 = deps({ resumeAi: vi.fn().mockResolvedValue(false) });
    expect(await runHandoffFollowup(ev, d2, after(HANDOFF_AI_RESUME_MS))).toEqual({ done: "skipped", reason: "taken_while_sending" });
  });
  it("a failed or throwing send releases the claim so the next message tries again", async () => {
    const failed = deps({ sendAi: vi.fn().mockResolvedValue({ status: "failed" }) });
    expect(await runHandoffFollowup(ev, failed, after(60_000))).toEqual({ done: "skipped", reason: "send_failed" });
    expect(failed.releaseWait).toHaveBeenCalled();
    const threw = deps({ sendAi: vi.fn().mockRejectedValue(new Error("boom")) });
    expect(await runHandoffFollowup(ev, threw, after(60_000))).toEqual({ done: "skipped", reason: "send_failed" });
    expect(threw.releaseWait).toHaveBeenCalled();
  });
  it("a counselor reply: nothing, and not a hand-off case for holding either (skip)", async () => {
    const s = state({ lines: [...state().lines, { author_type: "human_agent", content_text: "hi", created_at: iso(HANDED_AT + 5_000) }] });
    const d = deps({}, s);
    expect(await runHandoffFollowup(ev, d, after(HANDOFF_AI_RESUME_MS * 2))).toEqual({ done: "skipped", reason: "human_replied" });
    expect(d.sendAi).not.toHaveBeenCalled();
    expect(d.resumeAi).not.toHaveBeenCalled();
  });
  it("no state / not a hand-off: reports not_handed_over so the caller uses the holding rules", async () => {
    expect(await runHandoffFollowup(ev, deps({}, null))).toEqual({ done: "not_handed_over" });
    expect(await runHandoffFollowup(ev, deps({}, state({ conversationMeta: {} })))).toEqual({ done: "not_handed_over" });
  });
});

describe("the sweeper's proactive hand-off check (the visitor wrote nothing since)", () => {
  // The AI's own hand-off message is the last one: nobody is "waiting" in the usual sense, but the visitor was promised a person.
  const quiet = (over: Partial<ChatState> & { meta?: Record<string, unknown> } = {}) => state({ lastAuthorType: "ai_agent", lines: [{ author_type: "customer", content_text: "Can I talk to someone?", created_at: iso(HANDED_AT - 5_000) }, { author_type: "ai_agent", content_text: "Passed to counselors", created_at: iso(HANDED_AT) }], ...over });

  it("decides 'resume' at 2 minutes even though the visitor did not write last; never 'ack'", () => {
    expect(decideHandoffFollowup(true, quiet(), after(HANDOFF_AI_RESUME_MS), { proactive: true })).toEqual({ action: "resume" });
    expect(decideHandoffFollowup(true, quiet(), after(60_000), { proactive: true })).toEqual({ action: "not_handed_over" });
    // the normal (on-message) path still needs the visitor to have written last
    expect(decideHandoffFollowup(true, quiet(), after(HANDOFF_AI_RESUME_MS))).toEqual({ action: "not_handed_over" });
  });
  it("sends the busy message and creates the task by itself, once", async () => {
    const d = deps({}, quiet());
    expect(await runProactiveHandoff(ev, d, after(HANDOFF_AI_RESUME_MS + 5_000))).toEqual({ done: "resumed" });
    expect(d.sendAi).toHaveBeenCalledWith(expect.objectContaining({ kind: "busy", text: HANDOFF_BUSY_MESSAGE, ask: "whatsapp" }));
    expect(d.createCallbackTask).toHaveBeenCalledTimes(1);
  });
  it("does nothing before 2 minutes, after a counselor replied, once the AI resumed, or when somebody owns the chat", async () => {
    const early = deps({}, quiet());
    expect(await runProactiveHandoff(ev, early, after(60_000))).toEqual({ done: "not_handed_over" });
    const human = deps({}, quiet({ lines: [...quiet().lines, { author_type: "human_agent", content_text: "hi", created_at: iso(HANDED_AT + 1_000) }] }));
    expect(await runProactiveHandoff(ev, human, after(HANDOFF_AI_RESUME_MS * 2))).toEqual({ done: "skipped", reason: "human_replied" });
    const resumed = deps({}, quiet({ meta: { ai_resumed_at: iso(HANDED_AT + HANDOFF_AI_RESUME_MS) } }));
    expect(await runProactiveHandoff(ev, resumed, after(HANDOFF_AI_RESUME_MS * 3))).toEqual({ done: "not_handed_over" });
    const taken = deps({ stillUnowned: vi.fn().mockResolvedValue(false) }, quiet());
    expect(await runProactiveHandoff(ev, taken, after(HANDOFF_AI_RESUME_MS))).toEqual({ done: "skipped", reason: "taken_while_sending" });
    for (const d of [early, human, resumed, taken]) {
      expect(d.sendAi).not.toHaveBeenCalled();
      expect(d.createCallbackTask).not.toHaveBeenCalled();
    }
  });
  it("no state means nothing to do", async () => {
    expect(await runProactiveHandoff(ev, deps({}, null))).toEqual({ done: "not_handed_over" });
  });
});
