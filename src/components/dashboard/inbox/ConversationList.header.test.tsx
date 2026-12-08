// @vitest-environment jsdom
// EDGEX-218: the Inbox list header. Status switch, search, Filter button count and the chip row (only when a filter is on).

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, cleanup, screen, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { ConversationList } from "./ConversationList";

afterEach(cleanup);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>;
const row = (over: Row): Row => ({
  id: "c1", provider: "whatsapp", channel_id: "ch1", contact_display_name: "Ram", contact_phone: "+9771", last_message_preview: "Hi",
  last_message_at: "2026-11-24T10:00:00Z", unread_count: 0, status: "open", assignee_type: "unassigned", assigned_to_user_id: null,
  lead_id: null, ...over,
});
const CHANNELS = [
  { id: "ch1", provider: "whatsapp", display_name: "WhatsApp", external_account_id: "1", status: "active" },
  { id: "ch2", provider: "chatwoot", display_name: "Website", external_account_id: "2", status: "active" },
];

function show(over: Partial<React.ComponentProps<typeof ConversationList>> = {}) {
  const props = {
    conversations: [row({ id: "a", contact_display_name: "Sita Gurung" }), row({ id: "b", contact_display_name: "Bishal", last_message_preview: "September intake?" })],
    channels: CHANNELS, selectedId: null, onSelect: vi.fn(),
    filterStatus: "open" as const, filterAssignee: "all" as const, filterChannel: "all",
    onFilterStatus: vi.fn(), onFilterAssignee: vi.fn(), onFilterChannel: vi.fn(),
    currentUserId: "me", ...over,
  };
  return { ...render(<ConversationList {...props} />), props };
}

describe("Inbox list header", () => {
  it("shows the title once, the Open/Closed/All switch and the open count", () => {
    show();
    expect(screen.getByRole("heading", { name: "Inbox" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Open/ })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("radio", { name: "Closed" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "All" })).toBeInTheDocument();
    expect(screen.getByTestId("open-count")).toHaveTextContent("2");
  });

  it("no filter on: no chip row, no 'Clear all', no count on the Filter button", () => {
    show();
    expect(screen.queryByTestId("filter-chips")).toBeNull();
    expect(screen.queryByText("Clear all")).toBeNull();
    expect(screen.queryByTestId("filter-count")).toBeNull();
  });

  it("a filter on: one chip each, the count, and removing a chip clears only that filter", () => {
    const { props } = show({ filterAssignee: "mine", filterChannel: "ch2" });
    expect(screen.getByTestId("filter-count")).toHaveTextContent("2");
    fireEvent.click(screen.getByRole("button", { name: "Remove filter Me" }));
    expect(props.onFilterAssignee).toHaveBeenCalledWith("all");
    expect(props.onFilterChannel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    expect(props.onFilterChannel).toHaveBeenCalledWith("all");
  });

  it("switching status calls back with the new value", () => {
    const { props } = show();
    fireEvent.click(screen.getByRole("radio", { name: "Closed" }));
    expect(props.onFilterStatus).toHaveBeenCalledWith("closed");
  });

  it("search narrows the list by name or last message, and '/' focuses it", () => {
    show();
    const box = screen.getByRole("searchbox", { name: "Search conversations" });
    fireEvent.keyDown(document.body, { key: "/" });
    expect(box).toHaveFocus();
    fireEvent.change(box, { target: { value: "september" } });
    expect(screen.queryByText("Sita Gurung")).toBeNull();
    expect(screen.getByText("Bishal")).toBeInTheDocument();
  });
});

describe("Inbox list groups (EDGEX-218 part 2c)", () => {
  const rows = [
    row({ id: "w1", provider: "chatwoot", contact_display_name: "Waiting Web" }),
    row({ id: "m1", contact_display_name: "Mine WA", assigned_to_user_id: "me", assignee_type: "human" }),
    row({ id: "o1", contact_display_name: "Other WA" }),
  ];
  const headings = (c: HTMLElement) => Array.from(c.querySelectorAll("[data-group-heading]")).map((e) => e.textContent);

  it("Open is grouped, with counts, empty groups left out", () => {
    const { container } = show({ conversations: rows });
    expect(headings(container)).toEqual(["Needs you1", "You're handling1", "Other1"]);
  });
  it("Closed and All are one flat list with no headings", () => {
    expect(headings(show({ conversations: rows, filterStatus: "closed" }).container)).toEqual([]);
    cleanup();
    expect(headings(show({ conversations: rows, filterStatus: "all" }).container)).toEqual([]);
  });
});
