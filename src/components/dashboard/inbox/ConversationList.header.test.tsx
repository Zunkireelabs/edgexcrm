// @vitest-environment jsdom
// EDGEX-218: the Inbox list header. Status switch, search, Filter button count and the chip row (only when a filter is on).

import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";
import { render, cleanup, screen, fireEvent, act } from "@testing-library/react";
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

describe("Inbox rows (EDGEX-218 part 2d)", () => {
  it("initials avatar ('#' for a phone-only contact) with the channel named on the corner icon", () => {
    const { container } = show({
      conversations: [row({ id: "a", contact_display_name: "Sita Gurung" }), row({ id: "b", provider: "chatwoot", contact_display_name: null, contact_phone: "+9779801" })],
    });
    expect(screen.getByText("SG")).toBeInTheDocument();
    expect(screen.getByText("#")).toBeInTheDocument();
    expect(screen.getByText("+9779801")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "WhatsApp" })).toHaveAttribute("title", "WhatsApp");
    expect(screen.getByRole("img", { name: "Website chat" })).toBeInTheDocument();
    // the old grey provider text box is gone
    expect(container.querySelector(".bg-muted")).toBeNull();
  });

  it("unread rows show a count, and a linked lead is a muted icon with a tooltip", () => {
    show({ conversations: [row({ id: "a", unread_count: 3, lead_id: "L1" })] });
    expect(screen.getByTestId("unread-count")).toHaveTextContent("3");
    expect(screen.getByRole("img", { name: "Linked to lead" })).toHaveAttribute("title", "Linked to lead");
  });

  it("tags use the shared StatusDot tones; AI replying uses the AI badge", () => {
    const meta = { needs_human: { at: "2026-11-25T10:00:00Z", reason: "out_of_knowledge" } };
    const { container } = show({
      conversations: [
        row({ id: "h", provider: "chatwoot", meta }),
        row({ id: "w", provider: "chatwoot" }),
        row({ id: "ai", provider: "chatwoot", ai_autonomy: "autonomous" }),
        row({ id: "m", provider: "chatwoot", assignee_type: "human", assigned_to_user_id: "me" }),
        row({ id: "t", provider: "chatwoot", assignee_type: "human", assigned_to_user_id: "x" }),
      ],
    });
    const tags = Array.from(container.querySelectorAll("[data-claim-chip]")).map((e) => [e.textContent, e.getAttribute("data-tone") ?? e.getAttribute("data-variant")]);
    expect(tags).toEqual([
      ["Needs a human", "danger"],
      ["Waiting to accept", "warning"],
      ["You're handling", "success"],
      ["A teammate handling", "neutral"],
      ["AI replying", "ai"],
    ]);
  });

  it("clicking a row selects it and marks it current", () => {
    const { props } = show({ selectedId: "a", conversations: [row({ id: "a", contact_display_name: "Sita" }), row({ id: "b", contact_display_name: "Bishal" })] });
    expect(screen.getByRole("button", { name: /Sita/ })).toHaveAttribute("aria-current", "true");
    fireEvent.click(screen.getByRole("button", { name: /Bishal/ }));
    expect(props.onSelect).toHaveBeenCalledWith("b");
  });
});

describe("Inline Accept (EDGEX-218 part 2e)", () => {
  const meta = { needs_human: { at: "2026-11-25T10:00:00Z", reason: "out_of_knowledge" } };
  const rows = [
    row({ id: "wait", provider: "chatwoot", contact_display_name: "Waiting" }),
    row({ id: "human", provider: "chatwoot", contact_display_name: "Human", meta }),
    row({ id: "ai", provider: "chatwoot", contact_display_name: "Bot", ai_autonomy: "autonomous" }),
    row({ id: "mine", provider: "chatwoot", contact_display_name: "Mine", assignee_type: "human", assigned_to_user_id: "me" }),
    row({ id: "wa", provider: "whatsapp", contact_display_name: "WA" }),
  ];
  const acceptButtons = () => screen.queryAllByRole("button", { name: /^Accept chat with/ }).map((b) => b.getAttribute("aria-label"));

  it("shows Accept only on Needs you rows (waiting or needs a human), never on AI, owned or other-channel rows", () => {
    show({ conversations: rows, onAccept: vi.fn(async () => {}) });
    expect(acceptButtons()).toEqual(["Accept chat with Human", "Accept chat with Waiting"]);
  });

  it("no Accept in the flat Closed / All lists, or without an onAccept handler", () => {
    show({ conversations: rows, onAccept: vi.fn(async () => {}), filterStatus: "all" });
    expect(acceptButtons()).toEqual([]);
    cleanup();
    show({ conversations: rows });
    expect(acceptButtons()).toEqual([]);
  });

  it("calls onAccept once with that chat, does not also select the row, and is disabled while it runs", async () => {
    let finish!: () => void;
    const onAccept = vi.fn(() => new Promise<void>((r) => { finish = r; }));
    const { props } = show({ conversations: [rows[0]], onAccept });
    const btn = screen.getByRole("button", { name: "Accept chat with Waiting" });
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(onAccept).toHaveBeenCalledWith("wait");
    expect(props.onSelect).not.toHaveBeenCalled();
    expect(btn).toBeDisabled();
    await act(async () => finish());
    expect(btn).not.toBeDisabled();
  });
});

describe("Channel names and sandbox (EDGEX-218 part 2f)", () => {
  const channels = [
    { id: "ch1", provider: "whatsapp", display_name: "Whatsapp", external_account_id: "1", status: "active" },
    { id: "ch2", provider: "chatwoot", display_name: "Website chat", external_account_id: "2", status: "active" },
    { id: "sb", provider: "sandbox", display_name: "Sandbox (dev)", external_account_id: "3", status: "active" },
  ];
  const rows = [row({ id: "a", contact_display_name: "Real Person" }), row({ id: "s", provider: "sandbox", channel_id: "sb", contact_display_name: "Test Bot" })];
  const openMenu = () => fireEvent.click(screen.getByRole("button", { name: /Filter/ }));
  beforeAll(() => {
    globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  });

  it("a counselor never sees the sandbox channel or its chats, and brand names are spelled right", () => {
    show({ conversations: rows, channels, userRole: "counselor" });
    expect(screen.queryByText("Test Bot")).toBeNull();
    expect(screen.getByTestId("open-count")).toHaveTextContent("1");
    openMenu();
    expect(screen.getByRole("checkbox", { name: "WhatsApp" })).toBeInTheDocument();
    expect(screen.queryByRole("checkbox", { name: "Sandbox (dev)" })).toBeNull();
  });

  it("an owner sees them", () => {
    show({ conversations: rows, channels, userRole: "owner" });
    expect(screen.getByText("Test Bot")).toBeInTheDocument();
    openMenu();
    expect(screen.getByRole("checkbox", { name: "Sandbox (dev)" })).toBeInTheDocument();
  });

  it("the channel chip uses the fixed name", () => {
    show({ conversations: rows, channels, filterChannel: "ch1" });
    expect(screen.getByRole("button", { name: "Remove filter WhatsApp" })).toBeInTheDocument();
  });
});

describe("'/' shortcut safety (EDGEX-218 review fix)", () => {
  it("does nothing while a dialog or popover is open", () => {
    show();
    const box = screen.getByRole("searchbox", { name: "Search conversations" });
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("data-state", "open");
    document.body.appendChild(dialog);
    fireEvent.keyDown(document.body, { key: "/" });
    expect(box).not.toHaveFocus();
    dialog.remove();

    const popper = document.createElement("div");
    popper.setAttribute("data-radix-popper-content-wrapper", "");
    document.body.appendChild(popper);
    fireEvent.keyDown(document.body, { key: "/" });
    expect(box).not.toHaveFocus();
    popper.remove();
  });

  it("does nothing when another handler already used the key, or while typing in a field", () => {
    show();
    const box = screen.getByRole("searchbox", { name: "Search conversations" });
    const other = (e: KeyboardEvent) => e.preventDefault();
    document.addEventListener("keydown", other, { capture: true });
    fireEvent.keyDown(document.body, { key: "/" });
    expect(box).not.toHaveFocus();
    document.removeEventListener("keydown", other, { capture: true });

    const ta = document.createElement("textarea");
    document.body.appendChild(ta);
    ta.focus();
    fireEvent.keyDown(ta, { key: "/" });
    expect(ta).toHaveFocus();
    ta.remove();
  });
});

describe("Empty state (EDGEX-218 part 2g)", () => {
  it("nothing filtered and no chats: 'No conversations yet', no button", () => {
    show({ conversations: [] });
    expect(screen.getByText("No conversations yet")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });

  it("a search with no match: friendly message, and Clear filters empties the search and the filters", () => {
    const { props } = show({ filterAssignee: "mine" });
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "zzz-nobody" } });
    expect(screen.getByText("No conversations here")).toBeInTheDocument();
    expect(screen.getByText("Try another filter, or clear them.")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(screen.getByRole("searchbox")).toHaveValue("");
    expect(props.onFilterAssignee).toHaveBeenCalledWith("all");
    expect(props.onFilterChannel).toHaveBeenCalledWith("all");
  });

  it("a filter on with no chats shows the Clear filters button too", () => {
    show({ conversations: [], filterChannel: "ch2" });
    expect(screen.getByRole("button", { name: "Clear filters" })).toBeInTheDocument();
  });
});
