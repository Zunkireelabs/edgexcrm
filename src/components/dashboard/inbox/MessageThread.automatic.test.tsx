// @vitest-environment jsdom
// An automatic message a WhatsApp student received must not look like a team-only note.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { MessageThread } from "./MessageThread";

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(cleanup);

const text = "Of course. I'm asking a counselor to join this chat.";
const row = (over: Record<string, unknown>) => ({ id: "m1", direction: "outbound", author_type: "system", content_text: text, attachments: [], status: "sent", created_at: new Date().toISOString(), ...over });
const show = (message: Record<string, unknown>, provider = "whatsapp") =>
  render(
    <MessageThread conversation={{ id: "c1", provider, external_contact_id: "977", contact_display_name: "Sita", assignee_type: "human", assigned_to_user_id: "me" }}
      messages={[message]} loading={false} currentUserId="me" userRole="staff" onSend={vi.fn()} onApproveDraft={vi.fn()} onRetry={vi.fn()} />,
  ).container;

describe("system rows in a WhatsApp thread", () => {
  it.each([
    ["sent", { queued_at: "2026-12-16T06:00:00Z", provider_message_id: "wamid.1" }],
    ["still sending", { queued_at: "2026-12-16T06:00:00Z", status: "queued" }],
    ["sent before queued_at existed", { provider_message_id: "wamid.1" }],
  ])("%s: an outgoing bubble labelled Automatic message", (_n, over) => {
    const c = show(row(over));
    expect(screen.getByText("Automatic message")).toBeInTheDocument();
    expect(c.querySelector("[data-system-note]")).toBeNull();
    expect(screen.getByText(text)).toHaveClass("bg-primary");
  });
  it("failed: the bubble says why it failed", () => {
    show(row({ queued_at: "2026-12-16T06:00:00Z", status: "failed", error: "[131000] WhatsApp had a temporary problem." }));
    expect(screen.getByText("Automatic message")).toBeInTheDocument();
    expect(screen.getByText("WhatsApp had a temporary problem.")).toBeInTheDocument();
  });
  it("a team note stays a grey line", () => {
    const c = show(row({ content_text: "Nisha accepted this chat" }));
    expect(c.querySelector("[data-system-note]")).toHaveTextContent("Nisha accepted this chat");
    expect(screen.queryByText("Automatic message")).toBeNull();
  });
  it("website chat is as it was, even for a row that was sent", () => {
    const c = show(row({ queued_at: "2026-12-16T06:00:00Z", provider_message_id: "cw-1" }), "chatwoot");
    expect(c.querySelector("[data-system-note]")).toHaveTextContent(text);
    expect(screen.queryByText("Automatic message")).toBeNull();
  });
});
