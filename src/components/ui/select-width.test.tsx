// @vitest-environment jsdom
// EDGEX-239 Part 4: a Select trigger fills its column by default (same as SearchableSelect); an inline caller opts out with w-auto.
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import { Select, SelectTrigger, SelectValue } from "./select";
import { SELECT_TRIGGER } from "./menu-tokens";

describe("Select trigger width (EDGEX-239)", () => {
  it("the shared token is w-full, not w-fit", () => {
    expect(SELECT_TRIGGER).toContain("w-full");
    expect(SELECT_TRIGGER).not.toContain("w-fit");
  });
  it("a bare SelectTrigger fills its column", () => {
    render(<Select><SelectTrigger aria-label="a"><SelectValue placeholder="x" /></SelectTrigger></Select>);
    expect(screen.getByLabelText("a").className).toContain("w-full");
  });
  it("an inline caller's w-auto replaces w-full (tailwind-merge), keeping its min-w", () => {
    render(<Select><SelectTrigger aria-label="b" className="w-auto min-w-[150px]"><SelectValue placeholder="x" /></SelectTrigger></Select>);
    const c = screen.getByLabelText("b").className;
    expect(c).toContain("w-auto");
    expect(c).not.toContain("w-full");
    expect(c).toContain("min-w-[150px]");
  });
});
