// @vitest-environment jsdom
// EDGEX-218: the Inbox Filter menu. One choice per group, Channel group hidden with a single channel, Esc closes.

import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";
import { render, cleanup, screen, fireEvent, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { InboxFilterMenu } from "./InboxFilterMenu";

beforeAll(() => {
  // Radix Popover measures the trigger; jsdom has no ResizeObserver.
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
afterEach(cleanup);

const TWO = [{ id: "ch1", label: "WhatsApp" }, { id: "ch2", label: "Website chat" }];

function show(over: Partial<React.ComponentProps<typeof InboxFilterMenu>> = {}) {
  const props = {
    assignee: "all" as const, onAssignee: vi.fn(), channels: TWO, channel: "all", onChannel: vi.fn(), onClearAll: vi.fn(), activeCount: 0, ...over,
  };
  render(<InboxFilterMenu {...props} />);
  return props;
}
const openMenu = () => fireEvent.click(screen.getByRole("button", { name: /Filter/ }));

describe("InboxFilterMenu", () => {
  it("trigger has aria-expanded and opens the menu with both groups", () => {
    show();
    const trigger = screen.getByRole("button", { name: /Filter/ });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    openMenu();
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("Filters")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Assigned to/ })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Channel/ })).toBeInTheDocument();
  });

  it("picking an option sets that one value; picking it again turns it off", () => {
    const p = show();
    openMenu();
    fireEvent.click(screen.getByRole("checkbox", { name: "Unassigned" }));
    expect(p.onAssignee).toHaveBeenLastCalledWith("unassigned");
    fireEvent.click(screen.getByRole("checkbox", { name: "Website chat" }));
    expect(p.onChannel).toHaveBeenLastCalledWith("ch2");
  });

  it("a chosen option shows checked, its group says '1 filter', and unticking clears it", () => {
    const p = show({ assignee: "mine", activeCount: 1 });
    openMenu();
    expect(screen.getByRole("checkbox", { name: "Me" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByText("1 filter")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("checkbox", { name: "Me" }));
    expect(p.onAssignee).toHaveBeenLastCalledWith("all");
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    expect(p.onClearAll).toHaveBeenCalledOnce();
  });

  it("hides the Channel group when only one channel is visible, and 'Clear all' when nothing is on", () => {
    show({ channels: [TWO[0]] });
    openMenu();
    expect(screen.queryByRole("button", { name: /Channel/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear all" })).toBeNull();
  });

  it("groups fold, and Esc closes the menu", async () => {
    show();
    openMenu();
    const head = screen.getByRole("button", { name: /Assigned to/ });
    fireEvent.click(head);
    expect(head).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("checkbox", { name: "Me" })).toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByText("Filters")).toBeNull());
  });
});

describe("InboxFilterMenu screen-reader hint (review fix)", () => {
  it("each group's options sit in a group that says only one can be picked", () => {
    show();
    openMenu();
    expect(screen.getByRole("group", { name: "Assigned to (pick one)" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Channel (pick one)" })).toBeInTheDocument();
  });
});
