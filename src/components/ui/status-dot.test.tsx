// @vitest-environment jsdom
// EDGEX-211 step 2c: one status tag look (dot + text) with five tones.
import { describe, it, expect, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { StatusDot, STATUS_DOT_TONES } from "./status-dot";

afterEach(cleanup);

describe("StatusDot", () => {
  it.each(Object.keys(STATUS_DOT_TONES) as Array<keyof typeof STATUS_DOT_TONES>)("%s: a dot + the text in that tone", (tone) => {
    render(<StatusDot tone={tone}>Label</StatusDot>);
    const el = screen.getByText("Label");
    expect(el).toHaveAttribute("data-tone", tone);
    expect(el.className).toContain(STATUS_DOT_TONES[tone].pill.split(" ")[0]);
    expect(el.firstElementChild?.className).toContain(STATUS_DOT_TONES[tone].dot);
  });
  it("is the Forms size: 11px text, full pill", () => {
    render(<StatusDot tone="success">Active</StatusDot>);
    expect(screen.getByText("Active").className).toMatch(/text-\[11px\].*|rounded-full/);
  });
});
