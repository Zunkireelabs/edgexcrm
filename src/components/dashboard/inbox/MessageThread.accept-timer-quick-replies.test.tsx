// @vitest-environment jsdom
//
// EDGEX-289 (Accept and hand-over) together with what EDGEX-286 / 287 put in the same component: the 24-hour reply timer and
// quick replies. They were built on separate branches, so these pin how they behave on one screen.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, act } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { MessageThread } from "./MessageThread";

const NOW = Date.parse("2026-12-16T12:00:00Z");
const H = 3_600_000;
const ago = (ms: number) => new Date(NOW - ms).toISOString();

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(NOW);
  Element.prototype.scrollIntoView = vi.fn();
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ data: [{ id: "q1", title: "Office address", body: "We are at Putalisadak." }] }) })));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const chat = (owner: string | null, over: Record<string, unknown> = {}) => ({
  id: "c1", provider: "whatsapp", external_contact_id: "977", contact_display_name: "Sita", status: "open",
  inbox_channels: { accept_required: true },
  assignee_type: owner ? "human" : "unassigned", assigned_to_user_id: owner,
  meta: owner ? {} : { needs_human: { at: ago(0), reason: "asked_for_person" } },
  ...over,
});
const student = (msAgo: number) => ({ id: `in-${msAgo}`, direction: "inbound", author_type: "customer", content_text: "Can I talk to someone?", attachments: [], status: "received", created_at: ago(msAgo) });
const automatic = (msAgo: number) => ({
  id: `auto-${msAgo}`, direction: "outbound", author_type: "system", content_text: "Of course. I'm asking a counselor to join this chat.", attachments: [], status: "delivered",
  created_at: ago(msAgo), queued_at: ago(msAgo), provider_message_id: "wamid.auto",
});
const note = { id: "note", direction: "outbound", author_type: "system", content_text: "Nisha accepted this chat", attachments: [], status: "sent", created_at: ago(0) };

function show(conversation: Record<string, unknown>, messages: Record<string, unknown>[], role = "staff") {
  const onSend = vi.fn(async () => true as boolean | void);
  const el = (c: Record<string, unknown>) => (
    <MessageThread conversation={c} messages={messages} loading={false} currentUserId="me" userRole={role}
      ownerName="Nisha" onSend={onSend} onApproveDraft={vi.fn()} onRetry={vi.fn()} onAccept={vi.fn()} onTakeOver={vi.fn()} onHandover={vi.fn()} />
  );
  const r = render(el(conversation));
  return { container: r.container, onSend, becomes: (c: Record<string, unknown>) => r.rerender(el(c)) };
}
const quickReplies = () => screen.queryByRole("button", { name: "Quick replies" });
const timer = (c: HTMLElement) => c.querySelector("[data-reply-timer]");

describe("quick replies on a chat that must be accepted", () => {
  it.each([
    ["a chat nobody has accepted", chat(null), "staff"],
    ["a chat nobody has accepted, as an admin", chat(null), "admin"],
    ["a teammate's chat", chat("nisha"), "staff"],
    ["a teammate's chat, as an admin who has not taken over", chat("nisha"), "admin"],
  ])("there is no way to insert or send one in %s", (_name, conversation, role) => {
    show(conversation, [student(H)], role);
    expect(quickReplies()).toBeNull();
    expect(screen.queryByPlaceholderText(/Type a message/)).toBeNull();
  });

  it("the owner gets the button", () => {
    show(chat("me"), [student(H)]);
    expect(quickReplies()).toBeInTheDocument();
  });

  it("if the chat is handed to someone else while the list is open, the list goes away and nothing is sent", async () => {
    const t = show(chat("me"), [student(H)]);
    fireEvent.click(quickReplies()!);
    await act(async () => {});
    expect(screen.getByText("Office address")).toBeInTheDocument();
    t.becomes(chat("nisha"));
    expect(screen.queryByText("Office address")).toBeNull();
    expect(quickReplies()).toBeNull();
    expect(t.onSend).not.toHaveBeenCalled();
  });
});

describe("the 24-hour timer on a chat that must be accepted", () => {
  it.each([["waiting to be accepted", null], ["mine", "me"], ["a teammate's", "nisha"]])("shows on a chat that is %s", (_name, owner) => {
    const { container } = show(chat(owner), [student(6 * H)]);
    expect(timer(container)).toHaveTextContent("18 h left to reply");
  });

  it("an automatic message does not restart it", () => {
    const { container } = show(chat(null, { last_message_direction: "outbound", last_message_at: ago(60_000) }), [student(20 * H), automatic(60_000)]);
    expect(timer(container)).toHaveTextContent("4 h left to reply");
  });

  it("nor does the note that someone accepted", () => {
    const { container } = show(chat("me"), [student(20 * H), note]);
    expect(timer(container)).toHaveTextContent("4 h left to reply");
  });

  it("an automatic message does not reopen a window that has closed", () => {
    const { container } = show(chat("me", { last_message_direction: "outbound", last_message_at: ago(60_000) }), [student(25 * H), automatic(60_000)]);
    expect(timer(container)).toBeNull();
    expect(container.querySelector("[data-window-closed]")).toBeInTheDocument();
  });

  it("the student's next message does restart it", () => {
    const { container } = show(chat("me"), [student(25 * H), automatic(2 * H), student(H)]);
    expect(timer(container)).toHaveTextContent("23 h left to reply");
  });
});

describe("the Automatic message bubble beside the timer and quick replies", () => {
  it("is an outgoing bubble with its label, the timer is in the header, and a team note is still a grey line", () => {
    const { container } = show(chat("me"), [student(2 * H), automatic(H), note]);
    expect(screen.getByText("Automatic message")).toBeInTheDocument();
    expect(screen.getByText("Of course. I'm asking a counselor to join this chat.")).toHaveClass("bg-primary");
    expect(container.querySelectorAll("[data-automatic-label]")).toHaveLength(1);
    expect(container.querySelector("[data-system-note]")).toHaveTextContent("Nisha accepted this chat");
    expect(timer(container)).toHaveTextContent("22 h left to reply");
    expect(quickReplies()).toBeInTheDocument();
  });
});
