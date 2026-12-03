import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("@/lib/logger", () => ({ logger: { error: vi.fn(), warn: vi.fn(), info: vi.fn() } }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient: vi.fn() }));
vi.mock("@/lib/notifications", () => ({ NotificationTypes: { INBOX_MESSAGE_RECEIVED: "x" }, upsertThreadNotification: vi.fn() }));
vi.mock("@/lib/inbox/send-message", () => ({ sendMessage: vi.fn() }));

import { dispatchVisitorTurn, routeVisitorTurn, scheduleOffChatReply, type DispatchHooks, type OffChatDeps, type VisitorTurn } from "./dispatch";
import type { HandoffDeps } from "./handoff";

const turn = (over: Partial<VisitorTurn> = {}): VisitorTurn => ({ tenantId: "t1", conversationId: "c1", provider: "chatwoot", aiAutonomy: "autonomous", assigneeType: "unassigned", attachmentOnly: false, ...over });

describe("routeVisitorTurn", () => {
  it("AI on and the server set up: the AI", () => {
    expect(routeVisitorTurn(turn(), true)).toBe("ai");
  });
  it("AI off for the chat, or the server not set up: the off-chat path (hand-off follow-up / holding)", () => {
    expect(routeVisitorTurn(turn({ aiAutonomy: "off" }), true)).toBe("off_chat");
    expect(routeVisitorTurn(turn(), false)).toBe("off_chat");
  });
  it("a file with no words: the acknowledgement, whether the AI is on or off, and never the AI", () => {
    expect(routeVisitorTurn(turn({ attachmentOnly: true }), true)).toBe("attachment_ack");
    expect(routeVisitorTurn(turn({ attachmentOnly: true, aiAutonomy: "off" }), true)).toBe("attachment_ack");
  });
  it("a counselor owns it, or it is not a website chat: nothing at all", () => {
    expect(routeVisitorTurn(turn({ assigneeType: "human" }), true)).toBe("none");
    expect(routeVisitorTurn(turn({ assigneeType: "human", attachmentOnly: true }), true)).toBe("none");
    expect(routeVisitorTurn(turn({ provider: "whatsapp" }), true)).toBe("none");
  });
});

function hooks(serverEnabled = true): DispatchHooks & { [k: string]: ReturnType<typeof vi.fn> } {
  return { serverEnabled: () => serverEnabled, scheduleAi: vi.fn(), scheduleOffChat: vi.fn(), scheduleAttachmentAck: vi.fn() } as never;
}

describe("dispatchVisitorTurn", () => {
  it("starts exactly the one thing the route says", () => {
    const h = hooks();
    expect(dispatchVisitorTurn(turn(), h)).toBe("ai");
    expect(h.scheduleAi).toHaveBeenCalledWith({ tenantId: "t1", conversationId: "c1", receivedAt: undefined, createdAtMs: undefined }, undefined);
    expect(h.scheduleOffChat).not.toHaveBeenCalled();
    expect(h.scheduleAttachmentAck).not.toHaveBeenCalled();

    const off = hooks();
    expect(dispatchVisitorTurn(turn({ aiAutonomy: "off" }), off)).toBe("off_chat");
    expect(off.scheduleOffChat).toHaveBeenCalledTimes(1);
    expect(off.scheduleAi).not.toHaveBeenCalled();

    const file = hooks();
    expect(dispatchVisitorTurn(turn({ attachmentOnly: true }), file)).toBe("attachment_ack");
    expect(file.scheduleAttachmentAck).toHaveBeenCalledTimes(1);
    expect(file.scheduleAi).not.toHaveBeenCalled();
  });
  it("starts nothing for a counselor-owned chat", () => {
    const h = hooks();
    expect(dispatchVisitorTurn(turn({ assigneeType: "human" }), h)).toBe("none");
    expect(h.scheduleAi).not.toHaveBeenCalled();
    expect(h.scheduleOffChat).not.toHaveBeenCalled();
    expect(h.scheduleAttachmentAck).not.toHaveBeenCalled();
  });
  it("never throws, even when starting the reply does", () => {
    const h = hooks();
    vi.mocked(h.scheduleAi).mockImplementation(() => {
      throw new Error("boom");
    });
    expect(dispatchVisitorTurn(turn(), h)).toBe("none");
  });
});

describe("scheduleOffChatReply", () => {
  const flush = () => new Promise((r) => setTimeout(r, 5));
  function off(result: Awaited<ReturnType<typeof import("./handoff").runHandoffFollowup>> | "throw"): OffChatDeps & { holding: ReturnType<typeof vi.fn>; scheduleAi: ReturnType<typeof vi.fn> } {
    const handoff = (): HandoffDeps => ({
      serverEnabled: true,
      loadState: vi.fn().mockImplementation(async () => {
        if (result === "throw") throw new Error("db down");
        return null;
      }),
      stillUnowned: vi.fn(),
      sendAi: vi.fn(),
      claimWait: vi.fn(),
      releaseWait: vi.fn(),
      createCallbackTask: vi.fn(),
      resumeAi: vi.fn(),
    });
    return { handoff, holding: vi.fn(), scheduleAi: vi.fn() };
  }
  beforeEach(() => vi.clearAllMocks());

  it("not a hand-off (here: no chat state) falls back to the ordinary holding message", async () => {
    const d = off({ done: "not_handed_over" });
    scheduleOffChatReply({ tenantId: "t1", conversationId: "off-1" }, d);
    await flush();
    expect(d.holding).toHaveBeenCalledWith({ tenantId: "t1", conversationId: "off-1" });
    expect(d.scheduleAi).not.toHaveBeenCalled();
  });
  it("a failure inside never throws and sends the holding path nothing (the chat waits for a person)", async () => {
    const d = off("throw");
    scheduleOffChatReply({ tenantId: "t1", conversationId: "off-2" }, d);
    await flush();
    expect(d.holding).not.toHaveBeenCalled();
  });
  it("two quick messages for the same chat run the follow-up once at a time", async () => {
    const d = off({ done: "not_handed_over" });
    scheduleOffChatReply({ tenantId: "t1", conversationId: "off-3" }, d);
    scheduleOffChatReply({ tenantId: "t1", conversationId: "off-3" }, d);
    await flush();
    expect(d.holding).toHaveBeenCalledTimes(1);
  });
});
