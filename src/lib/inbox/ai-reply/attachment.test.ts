import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));

import { decideAttachmentAck, runAttachmentAck, type AttachmentDeps } from "./attachment";
import { ATTACHMENT_ACK_MESSAGE } from "./config";
import { INSIDE_HOURS, OUTSIDE_HOURS } from "./office-hours-fixture";
import type { ChatState } from "./run";

const state = (over: Partial<ChatState> = {}): ChatState => ({
  channelMeta: { website_chat_ai: { enabled: true, siteId: "admizz-edu" } },
  tenant: { ai_enabled: true, industry_id: "education_consultancy" },
  conversation: { provider: "chatwoot", status: "open", ai_autonomy: "autonomous", assignee_type: "unassigned", assigned_to_user_id: null },
  lastAuthorType: "customer",
  lastMessageId: "m1",
  lines: [{ author_type: "customer", content_text: null, has_attachments: true }],
  ...over,
});
const ev = { tenantId: "t1", conversationId: "c1" };
function deps(over: Partial<AttachmentDeps> = {}, st: ChatState | null = state()): AttachmentDeps & { [k: string]: ReturnType<typeof vi.fn> } {
  return {
    loadState: vi.fn().mockResolvedValue(st),
    stillUnowned: vi.fn().mockResolvedValue(true),
    sendAi: vi.fn().mockResolvedValue({ status: "sent" }),
    claimAck: vi.fn().mockResolvedValue(true),
    releaseAck: vi.fn().mockResolvedValue(undefined),
    notifyTeam: vi.fn().mockResolvedValue(undefined),
    ...over,
  } as never;
}

describe("attachment-only visitor message", () => {
  beforeEach(() => vi.clearAllMocks());

  it("sends the acknowledgement as an AI message (no AI question is asked) and tells the team", async () => {
    const d = deps();
    expect(await runAttachmentAck(ev, d, INSIDE_HOURS)).toEqual({ done: "sent" });
    expect(d.sendAi).toHaveBeenCalledWith({ ...ev, text: ATTACHMENT_ACK_MESSAGE, kind: "attachment", reason: null, siteId: "admizz-edu" });
    expect(ATTACHMENT_ACK_MESSAGE).toBe("Thanks, we've received your file. A counsellor will look at it.");
    expect(d.notifyTeam).toHaveBeenCalledWith("t1", "c1");
  });
  it("does not change ai_autonomy (the deps have no way to: only a send and a notification)", async () => {
    const d = deps();
    await runAttachmentAck(ev, d);
    expect(Object.keys(d).sort()).toEqual(["claimAck", "loadState", "notifyTeam", "releaseAck", "sendAi", "stillUnowned"]);
  });
  it("outside office hours it says when a counsellor will reply", async () => {
    const d = deps();
    await runAttachmentAck(ev, d, OUTSIDE_HOURS);
    expect(vi.mocked(d.sendAi).mock.calls[0][0].text).toBe("Thanks, we've received your file. We're closed now. A counsellor will reply from 10:00 AM tomorrow (Nepal time).");
  });
  it("once per turn: a second file within the window gets no second acknowledgement and no second notification", async () => {
    const d = deps({ claimAck: vi.fn().mockResolvedValue(false) });
    expect(await runAttachmentAck(ev, d)).toEqual({ done: "skipped", reason: "recent_ack" });
    expect(d.sendAi).not.toHaveBeenCalled();
    expect(d.notifyTeam).not.toHaveBeenCalled();
  });
  it("a reply already after the file (nothing owed), a counsellor-owned chat, another industry or channel, a closed chat: nothing", () => {
    expect(decideAttachmentAck(state({ lastAuthorType: "ai_agent" }))).toEqual({ send: false, reason: "visitor_not_last" });
    expect(decideAttachmentAck(state({ conversation: { provider: "chatwoot", status: "open", ai_autonomy: "autonomous", assignee_type: "human", assigned_to_user_id: "u1" } }))).toEqual({ send: false, reason: "human_owns_chat" });
    expect(decideAttachmentAck(state({ tenant: { ai_enabled: true, industry_id: "it_agency" } }))).toEqual({ send: false, reason: "wrong_industry" });
    expect(decideAttachmentAck(state({ conversation: { provider: "whatsapp", status: "open", ai_autonomy: "autonomous", assignee_type: "unassigned", assigned_to_user_id: null } }))).toEqual({ send: false, reason: "not_website_chat" });
    expect(decideAttachmentAck(state({ conversation: { provider: "chatwoot", status: "closed", ai_autonomy: "autonomous", assignee_type: "unassigned", assigned_to_user_id: null } }))).toEqual({ send: false, reason: "not_open" });
  });
  it("works whether the AI is on or off for the chat (a file is acknowledged either way)", async () => {
    const off = state({ conversation: { provider: "chatwoot", status: "open", ai_autonomy: "off", assignee_type: "unassigned", assigned_to_user_id: null } });
    expect(await runAttachmentAck(ev, deps({}, off))).toEqual({ done: "sent" });
  });
  it("a counsellor accepting at the last moment: nothing is sent and the claim is released", async () => {
    const d = deps({ stillUnowned: vi.fn().mockResolvedValue(false) });
    expect(await runAttachmentAck(ev, d)).toEqual({ done: "skipped", reason: "taken_while_sending" });
    expect(d.sendAi).not.toHaveBeenCalled();
    expect(d.releaseAck).toHaveBeenCalled();
  });
  it("a send that fails still tells the team that a file arrived, and releases the claim", async () => {
    const failed = deps({ sendAi: vi.fn().mockResolvedValue({ status: "failed" }) });
    expect(await runAttachmentAck(ev, failed)).toEqual({ done: "skipped", reason: "send_failed" });
    expect(failed.releaseAck).toHaveBeenCalled();
    expect(failed.notifyTeam).toHaveBeenCalled();
    const threw = deps({ sendAi: vi.fn().mockRejectedValue(new Error("boom")) });
    expect(await runAttachmentAck(ev, threw)).toEqual({ done: "skipped", reason: "send_failed" });
    expect(threw.notifyTeam).toHaveBeenCalled();
  });
  it("no state: nothing", async () => {
    expect(await runAttachmentAck(ev, deps({}, null))).toEqual({ done: "skipped", reason: "not_open" });
  });
});
