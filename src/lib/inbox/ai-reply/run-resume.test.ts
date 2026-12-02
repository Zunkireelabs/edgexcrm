import { describe, it, expect, vi } from "vitest";

const { info } = vi.hoisted(() => ({ info: vi.fn() }));
vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info } }));

import { needsResumeLine, runAiReply, type AiReplyDeps, type ChatState } from "./run";
import { AI_RESUME_LINE, HANDOFF_MESSAGE } from "./config";
import { INSIDE_HOURS, OUTSIDE_HOURS, pinInsideOfficeHours } from "./office-hours-fixture";

pinInsideOfficeHours();

const iso = (ms: number) => new Date(ms).toISOString();
const state = (over: Partial<ChatState> = {}): ChatState => ({
  channelMeta: { website_chat_ai: { enabled: true, siteId: "admizz-edu" } },
  tenant: { ai_enabled: true, industry_id: "education_consultancy" },
  conversation: { provider: "chatwoot", status: "open", ai_autonomy: "autonomous", assignee_type: "unassigned", assigned_to_user_id: null },
  conversationMeta: {},
  lastAuthorType: "customer",
  lastMessageId: "m1",
  lines: [{ author_type: "customer", content_text: "Study in the UK" }],
  ...over,
});
function deps(over: Partial<AiReplyDeps> = {}, st: ChatState | null = state()) {
  return {
    env: { url: "https://api.example.com", key: "k" },
    loadState: vi.fn().mockResolvedValue(st),
    latestMessageId: vi.fn().mockResolvedValue("m1"),
    stillUnowned: vi.fn().mockResolvedValue(true),
    ask: vi.fn().mockResolvedValue({ answer: "The UK has great universities.", needsHuman: false, reason: null }),
    sendAi: vi.fn().mockResolvedValue({ status: "sent" }),
    markHandoff: vi.fn().mockResolvedValue(undefined),
    markResumeLineSent: vi.fn().mockResolvedValue(undefined),
    ...over,
  } as AiReplyDeps & { sendAi: ReturnType<typeof vi.fn>; markResumeLineSent: ReturnType<typeof vi.fn>; markHandoff: ReturnType<typeof vi.fn> };
}
const ev = { tenantId: "t1", conversationId: "c1" };
const resumed = { needs_human: { at: iso(INSIDE_HOURS - 700_000), reason: "out_of_knowledge" }, ai_resumed_at: iso(INSIDE_HOURS - 5_000) };

describe("needsResumeLine", () => {
  it("true after a resume until the line has been said; false before any resume", () => {
    expect(needsResumeLine({})).toBe(false);
    expect(needsResumeLine(null)).toBe(false);
    expect(needsResumeLine({ ai_resumed_at: iso(1000) })).toBe(true);
    expect(needsResumeLine({ ai_resumed_at: iso(1000), ai_resume_line_sent_at: iso(2000) })).toBe(false);
  });
  it("a NEW resume (after the line was said for the previous one) needs the line again", () => {
    expect(needsResumeLine({ ai_resumed_at: iso(5000), ai_resume_line_sent_at: iso(2000) })).toBe(true);
  });
});

describe("the first answer after the AI resumes", () => {
  it("starts with the code-written line, then the answer, and records that it was said", async () => {
    const d = deps({}, state({ conversationMeta: resumed }));
    expect(await runAiReply(ev, d)).toMatchObject({ done: "answered" });
    expect(d.sendAi.mock.calls[0][0].text).toBe(`${AI_RESUME_LINE}\n\nThe UK has great universities.`);
    expect(AI_RESUME_LINE).toBe("While you wait for a counsellor, here's what I can tell you:");
    expect(d.markResumeLineSent).toHaveBeenCalledWith(ev);
  });
  it("only once per resume: the next answer has no line", async () => {
    const d = deps({}, state({ conversationMeta: { ...resumed, ai_resume_line_sent_at: iso(INSIDE_HOURS - 1_000) } }));
    await runAiReply(ev, d);
    expect(d.sendAi.mock.calls[0][0].text).toBe("The UK has great universities.");
    expect(d.markResumeLineSent).not.toHaveBeenCalled();
  });
  it("an ordinary chat that never resumed never gets the line", async () => {
    const d = deps();
    await runAiReply(ev, d);
    expect(d.sendAi.mock.calls[0][0].text).toBe("The UK has great universities.");
  });
  it("with cards, both the stored text and the widget's own words carry the line", async () => {
    const d = deps({ rich: true, ask: vi.fn().mockResolvedValue({ answer: "Here are options.", needsHuman: false, reason: null, blocks: [{ type: "quick_replies", options: [{ label: "UK" }, { label: "USA" }] }] }) }, state({ conversationMeta: resumed }));
    await runAiReply(ev, d);
    const sent = d.sendAi.mock.calls[0][0];
    expect(sent.text.startsWith(`${AI_RESUME_LINE}\n\n`)).toBe(true);
    if (sent.richText !== undefined) expect(sent.richText).toBe(`${AI_RESUME_LINE}\n\nHere are options.`);
  });
  it("a failed send does not use up the line", async () => {
    const d = deps({ sendAi: vi.fn().mockResolvedValue({ status: "failed" }) }, state({ conversationMeta: resumed }));
    expect(await runAiReply(ev, d)).toMatchObject({ done: "skipped", reason: "send_failed" });
    expect(d.markResumeLineSent).not.toHaveBeenCalled();
  });
  it("a hand-off again carries no line (the 10-minute clock restarts through markHandoff)", async () => {
    const d = deps({ ask: vi.fn().mockResolvedValue({ answer: "", needsHuman: true, reason: "out_of_knowledge" }) }, state({ conversationMeta: resumed }));
    expect(await runAiReply(ev, d)).toMatchObject({ done: "handed_over" });
    expect(d.sendAi.mock.calls[0][0].text).toBe(HANDOFF_MESSAGE);
    expect(d.markHandoff).toHaveBeenCalledWith({ ...ev, reason: "out_of_knowledge" });
    expect(d.markResumeLineSent).not.toHaveBeenCalled();
  });
  it("a failure to record the line never fails the answer", async () => {
    const d = deps({ markResumeLineSent: vi.fn().mockRejectedValue(new Error("db")) }, state({ conversationMeta: resumed }));
    expect(await runAiReply(ev, d)).toMatchObject({ done: "answered" });
  });
});

describe("hand-off wording and no_question logging", () => {
  it("the hand-off message says when a counsellor will reply when it is sent outside office hours", async () => {
    vi.setSystemTime(OUTSIDE_HOURS);
    const d = deps({ ask: vi.fn().mockResolvedValue({ answer: "", needsHuman: true, reason: "asked_for_person" }) });
    await runAiReply(ev, d);
    expect(d.sendAi.mock.calls[0][0].text).toBe("Thanks, I've passed your question to our counsellors. We're closed now. A counsellor will reply from 10:00 AM tomorrow (Nepal time).");
    vi.setSystemTime(INSIDE_HOURS);
  });
  it("no_question is logged at info level, with whether it was a file with no words", async () => {
    info.mockClear();
    const d = deps({}, state({ lines: [{ author_type: "customer", content_text: null, has_attachments: true }] }));
    expect(await runAiReply(ev, d)).toEqual({ done: "skipped", reason: "no_question" });
    expect(info).toHaveBeenCalledWith({ conversationId: "c1", attachmentOnly: true }, "AI reply skipped: no question to answer");
    expect(d.ask).not.toHaveBeenCalled();
    info.mockClear();
    await runAiReply(ev, deps({}, state({ lines: [{ author_type: "customer", content_text: "  " }] })));
    expect(info).toHaveBeenCalledWith({ conversationId: "c1", attachmentOnly: false }, "AI reply skipped: no question to answer");
  });
});
