// @vitest-environment jsdom
// EDGEX-286: "<n> h left to reply" tag in the thread header (WhatsApp only, only while the 24-hour window is open).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { MessageThread } from "./MessageThread";

const NOW = new Date("2026-12-15T12:00:00Z").getTime();
const MIN = 60_000, H = 3_600_000;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const inboundAgo = (ms: number): Row => ({ id: "m1", direction: "inbound", author_type: "customer", content_text: "hi", attachments: [], status: "received", created_at: new Date(NOW - ms).toISOString() });
function show(messages: Row[], over: Row = {}, hasOlder = false) {
  return render(
    <MessageThread conversation={{ id: "c1", provider: "whatsapp", external_contact_id: "977", contact_display_name: "Ram", ...over }}
      messages={messages} loading={false} hasOlder={hasOlder} currentUserId="me" userRole="staff"
      onSend={vi.fn()} onApproveDraft={vi.fn()} onRetry={vi.fn()} />,
  );
}
const tag = (c: HTMLElement) => c.querySelector("[data-reply-timer]");

describe("reply timer tag", () => {
  it("6 h after the student wrote: 18 h left, neutral", () => {
    const t = tag(show([inboundAgo(6 * H)]).container)!;
    expect(t).toHaveTextContent("18 h left to reply");
    expect(t).toHaveAttribute("data-tone", "neutral");
    expect(t.getAttribute("title")).toMatch(/^Normal replies allowed until /);
  });
  it("exactly 3 h left turns warning", () => {
    const t = tag(show([inboundAgo(21 * H)]).container)!;
    expect(t).toHaveTextContent("3 h left to reply");
    expect(t).toHaveAttribute("data-tone", "warning");
  });
  it("45 min left reads in minutes", () => {
    expect(tag(show([inboundAgo(24 * H - 45 * MIN)]).container)).toHaveTextContent("45 min left to reply");
  });
  it("under a minute left never reads 0", () => {
    expect(tag(show([inboundAgo(24 * H - 20_000)]).container)).toHaveTextContent("1 min left to reply");
  });
  it("exactly 24 h: still open by the banner rule, shown as 1 min left", () => {
    expect(tag(show([inboundAgo(24 * H)]).container)).toHaveTextContent("1 min left to reply");
  });
  it("closed window: no tag, the banner shows", () => {
    const { container } = show([inboundAgo(25 * H)]);
    expect(tag(container)).toBeNull();
    expect(container.querySelector("[data-window-closed]")).not.toBeNull();
  });
  it("no inbound loaded but older pages exist: no tag and no banner", () => {
    const { container } = show([], {}, true);
    expect(tag(container)).toBeNull();
    expect(container.querySelector("[data-window-closed]")).toBeNull();
  });
  it("website chat: no tag", () => {
    expect(tag(show([inboundAgo(H)], { provider: "chatwoot" }).container)).toBeNull();
  });
  it("as the minute timer runs the tag counts down, then becomes the banner", () => {
    const { container } = show([inboundAgo(24 * H - 90 * MIN)]);
    expect(tag(container)).toHaveTextContent("1 h left to reply");
    act(() => { vi.advanceTimersByTime(MIN * 31); });
    expect(tag(container)).toHaveTextContent("59 min left to reply");
    act(() => { vi.advanceTimersByTime(MIN * 60); });
    expect(tag(container)).toBeNull();
    expect(container.querySelector("[data-window-closed]")).not.toBeNull();
  });
});
