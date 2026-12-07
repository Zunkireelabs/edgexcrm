// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StatTile, StatTileRow } from "./stat-tile";
afterEach(cleanup);

describe("StatTile", () => {
  it("shows the label, the number and the note", () => {
    render(<StatTileRow><StatTile label="Active students" value="42" note="3 this week" /></StatTileRow>);
    expect(screen.getByText("Active students")).toBeTruthy();
    expect(screen.getByText("42")).toBeTruthy();
    expect(screen.getByText("3 this week")).toBeTruthy();
  });
  it("is a button only when it has a click handler", () => {
    const fn = vi.fn();
    const { rerender } = render(<StatTile label="New leads" value={5} onClick={fn} />);
    fireEvent.click(screen.getByRole("button"));
    expect(fn).toHaveBeenCalledTimes(1);
    rerender(<StatTile label="New leads" value={5} />);
    expect(screen.queryByRole("button")).toBeNull();
  });
  it("carries trailing and aside content", () => {
    render(<StatTile label="L" value="1" trailing={<i>+5%</i>} aside={<b>spark</b>} />);
    expect(screen.getByText("+5%")).toBeTruthy();
    expect(screen.getByText("spark")).toBeTruthy();
  });
});
