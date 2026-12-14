// @vitest-environment jsdom
//
// EDGEX-266: a chat opens on its newest messages; "Load older messages" adds older ones on top without moving what the
// person is reading, and without the "New messages" chip counting them.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { MessageThread } from "./MessageThread";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;

// jsdom has no layout: give every element 100px per child and a settable scrollTop.
const tops = new WeakMap<Element, number>();
beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  Object.defineProperty(HTMLElement.prototype, "scrollHeight", { configurable: true, get() { return this.childElementCount * 100; } });
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get() { return 500; } });
  Object.defineProperty(HTMLElement.prototype, "scrollTop", {
    configurable: true,
    get() { return tops.get(this) ?? 0; },
    set(v: number) { tops.set(this, v); },
  });
});
afterEach(cleanup);

const conv: Row = { id: "conv-1", provider: "chatwoot", assignee_type: "human", assigned_to_user_id: "me" };
const msg = (n: number): Row => ({
  id: `m${n}`, direction: "inbound", author_type: "customer", content_text: `Message ${n}`, attachments: [], status: "received",
  created_at: new Date(Date.UTC(2026, 11, 1) + n * 60_000).toISOString(),
});
const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => msg(from + i));

function setup(messages: Row[], hasOlder: boolean) {
  const onLoadOlder = vi.fn();
  const props = { conversation: conv, loading: false, currentUserId: "me", userRole: "admin", onSend: vi.fn(), onApproveDraft: vi.fn(), onLoadOlder };
  const view = render(<MessageThread {...props} messages={messages} hasOlder={hasOlder} />);
  const scroller = view.container.querySelector(".overflow-y-auto") as HTMLElement;
  const rerender = (next: Row[], older = hasOlder) => view.rerender(<MessageThread {...props} messages={next} hasOlder={older} />);
  return { onLoadOlder, scroller, rerender };
}
const scrollTo = (el: HTMLElement, top: number) => {
  el.scrollTop = top;
  fireEvent.scroll(el);
};

describe("Load older messages", () => {
  it("the button shows only when older messages exist", () => {
    setup(range(51, 100), false);
    expect(screen.queryByRole("button", { name: "Load older messages" })).toBeNull();
    cleanup();
    setup(range(51, 100), true);
    expect(screen.getByRole("button", { name: "Load older messages" })).toBeInTheDocument();
  });

  it("clicking it calls onLoadOlder; while loading it says Loading… and is disabled", () => {
    const { onLoadOlder } = setup(range(51, 100), true);
    fireEvent.click(screen.getByRole("button", { name: "Load older messages" }));
    expect(onLoadOlder).toHaveBeenCalledTimes(1);
    cleanup();
    render(<MessageThread conversation={conv} messages={range(51, 100)} loading={false} hasOlder loadingOlder currentUserId="me" userRole="admin" onSend={vi.fn()} onApproveDraft={vi.fn()} />);
    expect(screen.getByRole("button", { name: "Loading…" })).toBeDisabled();
  });

  it("keeps the reading position: 50 older rows on top leave the same message in view, with no new-messages chip", () => {
    const { scroller, rerender } = setup(range(51, 100), true);
    scrollTo(scroller, 300); // reading near the top
    const fromBottom = scroller.scrollHeight - scroller.scrollTop;
    fireEvent.click(screen.getByRole("button", { name: "Load older messages" }));
    rerender(range(1, 100));
    expect(scroller.scrollHeight - scroller.scrollTop).toBe(fromBottom);
    expect(scroller.scrollTop).toBe(300 + 50 * 100);
    expect(screen.queryByText(/New messages/)).toBeNull();
  });

  it("a new message at the end while scrolled up does show the chip", () => {
    const { scroller, rerender } = setup(range(51, 100), true);
    scrollTo(scroller, 300);
    rerender([...range(51, 100), msg(101)]);
    expect(screen.getByText(/New messages/)).toBeInTheDocument();
  });
});
