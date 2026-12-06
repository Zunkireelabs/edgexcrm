// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DateRangePresets } from "./date-range-presets";
afterEach(cleanup);

describe("DateRangePresets", () => {
  it("uses the shared sentence-case labels and reports the page's own ids", () => {
    const fn = vi.fn();
    render(<DateRangePresets value="7d" onValueChange={fn} options={[{ value: "today" }, { value: "7d" }, { value: "30d" }, { value: "custom" }]} />);
    expect(screen.getByRole("radio", { name: "Last 7 days" }).getAttribute("aria-checked")).toBe("true");
    for (const [label, id] of [["Today", "today"], ["Last 30 days", "30d"], ["Custom", "custom"]]) {
      fireEvent.click(screen.getByRole("radio", { name: label }));
      expect(fn).toHaveBeenLastCalledWith(id);
    }
  });
});
