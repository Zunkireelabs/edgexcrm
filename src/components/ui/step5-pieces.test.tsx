// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SectionTabs } from "./section-tabs";
import { ViewSwitch } from "./view-switch";
import { FilterChips } from "./filter-chips";
afterEach(cleanup);

describe("SectionTabs", () => {
  const items = [{ value: "a", label: "Blasts", count: 3 }, { value: "b", label: "Credits" }, { value: "c", label: "Settings" }];
  it("renders a tablist with the active tab selected and a count", () => {
    render(<SectionTabs aria-label="Sections" items={items} value="a" onValueChange={() => {}} />);
    expect(screen.getByRole("tablist", { name: "Sections" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: /Blasts/ }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tab", { name: "Credits" }).getAttribute("aria-selected")).toBe("false");
    expect(screen.getByText("3")).toBeTruthy();
  });
  it("calls onValueChange on click and on arrow keys", () => {
    const fn = vi.fn();
    render(<SectionTabs aria-label="Sections" items={items} value="a" onValueChange={fn} />);
    fireEvent.click(screen.getByRole("tab", { name: "Credits" }));
    expect(fn).toHaveBeenLastCalledWith("b");
    fireEvent.keyDown(screen.getByRole("tab", { name: /Blasts/ }), { key: "ArrowLeft" });
    expect(fn).toHaveBeenLastCalledWith("c");
    fireEvent.keyDown(screen.getByRole("tab", { name: /Blasts/ }), { key: "ArrowRight" });
    expect(fn).toHaveBeenLastCalledWith("b");
  });
});

describe("ViewSwitch", () => {
  it("is a radiogroup, shows the active item and reports changes (never deselects)", () => {
    const fn = vi.fn();
    render(<ViewSwitch aria-label="View" items={[{ value: "board", label: "Board" }, { value: "list", label: "List" }]} value="board" onValueChange={fn} />);
    expect(screen.getByRole("group", { name: "View" }) ?? screen.getByLabelText("View")).toBeTruthy();
    const board = screen.getByRole("radio", { name: "Board" });
    expect(board.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(board);
    expect(fn).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("radio", { name: "List" }));
    expect(fn).toHaveBeenCalledWith("list");
  });
});

describe("FilterChips", () => {
  it("marks the selected chip with aria-pressed, shows counts and reports clicks", () => {
    const fn = vi.fn();
    render(<FilterChips aria-label="Status" items={[{ value: "open", label: "Open", count: 4 }, { value: "closed", label: "Closed" }]} value="open" onValueChange={fn} />);
    expect(screen.getByRole("button", { name: /Open/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "Closed" }).getAttribute("aria-pressed")).toBe("false");
    expect(screen.getByText("4")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Closed" }));
    expect(fn).toHaveBeenCalledWith("closed");
  });
});
