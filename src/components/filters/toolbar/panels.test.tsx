// @vitest-environment jsdom

// EDGEX-236 Phase 1: values panel (picked-first, N picked, Clear, back) and field list (active count, no results).
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { useState } from "react";
import { FieldMenuPanel, ValuesPanel } from "./panels";
import type { OptionRow } from "./option-view";
import type { FieldDef } from "@/lib/filters/types";

Element.prototype.scrollIntoView = () => {};
afterEach(() => cleanup());

const FIELD = { key: "stage", label: "Stage", type: "select", filterable: true } as unknown as FieldDef;
const ROWS: OptionRow[] = ["Applied", "Offer", "Enrolled", "Rejected"].map((l, i) => ({ value: l.toLowerCase(), label: l, count: (i + 1) * 10 }));

function labels() {
  return screen.getAllByRole("option").map((o) => o.textContent);
}

function Harness({ start, onClear, onBack }: { start: string[]; onClear?: () => void; onBack?: () => void }) {
  const [sel, setSel] = useState(start);
  return (
    <ValuesPanel
      field={FIELD}
      rows={ROWS}
      selected={sel}
      onToggle={(v) => setSel((s) => (s.includes(v) ? s.filter((x) => x !== v) : [...s, v]))}
      onClear={() => {
        onClear?.();
        setSel([]);
      }}
      onBack={onBack}
    />
  );
}

describe("ValuesPanel (EDGEX-236)", () => {
  it("shows picked values first, counts on the right, and N picked", () => {
    render(<Harness start={["enrolled", "offer"]} />);
    expect(labels().map((t) => t?.replace(/\d+$/, ""))).toEqual(["Offer", "Enrolled", "Applied", "Rejected"]);
    expect(screen.getByTestId("filter-picked-count")).toHaveTextContent("2 picked");
    expect(screen.getByText("30")).toBeInTheDocument();
  });

  it("keeps the order stable while open: ticking a row does not move it", () => {
    render(<Harness start={["offer"]} />);
    const before = labels();
    fireEvent.click(screen.getByRole("option", { name: /Rejected/ }));
    expect(labels()).toEqual(before);
    expect(screen.getByTestId("filter-picked-count")).toHaveTextContent("2 picked");
  });

  it("EDGEX-239: no keyboard-hint bar; Clear stays in a slim row on the right, and the keyboard still works", () => {
    render(<Harness start={["offer"]} />);
    for (const t of ["move", "pick", "Esc to close", "open"]) expect(screen.queryByText(new RegExp(`^${t}$|\\s${t}$`))).toBeNull();
    expect(document.querySelector("kbd")).toBeNull();
    const clear = screen.getByTestId("filter-clear");
    expect(clear.parentElement?.className).toContain("h-9");
    expect(clear.parentElement?.className).toContain("justify-end");
  });

  it("hides the picked count at 0", () => {
    render(<Harness start={[]} />);
    expect(screen.queryByTestId("filter-picked-count")).toBeNull();
    expect(screen.getByTestId("filter-clear")).toBeDisabled();
  });

  it("Clear removes the picked values", () => {
    const onClear = vi.fn();
    render(<Harness start={["offer", "applied"]} onClear={onClear} />);
    fireEvent.click(screen.getByTestId("filter-clear"));
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("filter-picked-count")).toBeNull();
  });

  it("back button goes back; absent when no onBack", () => {
    const onBack = vi.fn();
    const { unmount } = render(<Harness start={[]} onBack={onBack} />);
    fireEvent.click(screen.getByLabelText("Back to fields"));
    expect(onBack).toHaveBeenCalled();
    unmount();
    render(<Harness start={[]} />);
    expect(screen.queryByLabelText("Back to fields")).toBeNull();
  });

  it("Space picks the highlighted row, ArrowDown moves", () => {
    render(<Harness start={[]} />);
    const input = screen.getByPlaceholderText("Search stages…");
    fireEvent.keyDown(input, { key: " " }); // row 0 (Applied)
    expect(screen.getByRole("option", { name: /Applied/ })).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: " " });
    expect(screen.getByRole("option", { name: /Offer/ })).toHaveAttribute("aria-selected", "true");
  });

  it("no results state with a Clear search button", () => {
    render(<Harness start={[]} />);
    fireEvent.change(screen.getByPlaceholderText("Search stages…"), { target: { value: "zzz" } });
    const empty = screen.getByTestId("filter-no-results");
    expect(empty).toHaveTextContent("No stages match “zzz”");
    fireEvent.click(within(empty).getByText("Clear search"));
    expect(screen.getAllByRole("option")).toHaveLength(4);
  });

  it("uses the blue 14px filter box when picked", () => {
    render(<Harness start={["offer"]} />);
    const boxes = document.querySelectorAll("[data-filter-box]");
    expect(boxes[0].className).toContain("bg-[#266df0]");
    expect(boxes[0].className).toContain("size-[14px]");
    expect(boxes[1].className).not.toContain("bg-[#266df0]");
  });
});

describe("FieldMenuPanel (EDGEX-236)", () => {
  const FIELDS = [FIELD, { key: "country", label: "Country", type: "select", filterable: true } as unknown as FieldDef];
  it("shows an active count only for fields with values, and a chevron on every row", () => {
    render(<FieldMenuPanel fields={FIELDS} mostUsedKeys={["stage"]} activeCount={(f) => (f.key === "stage" ? 2 : undefined)} onSelect={() => {}} />);
    expect(screen.getByRole("option", { name: /Stage/ })).toHaveTextContent("2");
    expect(screen.getByRole("option", { name: /Country/ })).not.toHaveTextContent(/\d/);
    expect(document.querySelectorAll("[role=option] svg").length).toBeGreaterThanOrEqual(4);
    expect(screen.queryByText("Esc to close")).toBeNull(); // EDGEX-239: no keyboard-hint bar
  });
  it("no matching fields uses the No results state", () => {
    render(<FieldMenuPanel fields={FIELDS} mostUsedKeys={[]} onSelect={() => {}} />);
    fireEvent.change(screen.getByPlaceholderText("Filter by…"), { target: { value: "qq" } });
    expect(screen.getByTestId("filter-no-results")).toHaveTextContent("No fields match “qq”");
  });
});

describe("states + phone sheet (EDGEX-236)", () => {
  it("loading options shows 4 skeleton rows and no no-results text", () => {
    render(<ValuesPanel field={FIELD} rows={[]} selected={[]} loading onToggle={() => {}} />);
    expect(screen.getByTestId("filter-loading").children).toHaveLength(4);
    expect(screen.queryByTestId("filter-no-results")).toBeNull();
  });

  it("a disabled option is greyed, not pickable, and shows its reason", () => {
    const onToggle = vi.fn();
    render(<ValuesPanel field={FIELD} rows={[{ value: "x", label: "Archived", disabled: true, hint: "Admins only" }]} selected={[]} onToggle={onToggle} />);
    const row = screen.getByRole("option", { name: /Archived/ });
    expect(row).toBeDisabled();
    expect(row.className).toContain("text-black/[.40]");
    expect(row).toHaveTextContent("Admins only");
    fireEvent.click(row);
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("in a phone sheet: 44px rows, 20px boxes, 16px search, sticky Clear + Done", async () => {
    const { BottomSheet } = await import("@/components/ui/bottom-sheet");
    const onDone = vi.fn();
    render(
      <BottomSheet open onOpenChange={() => {}} title="Stage" testId="sh">
        <ValuesPanel field={FIELD} rows={ROWS} selected={["offer"]} onToggle={() => {}} onClear={() => {}} onDone={onDone} />
      </BottomSheet>,
    );
    const row = screen.getAllByRole("option")[0];
    expect(row.className).toContain("!h-11");
    expect(row.className).toContain("!text-[15px]");
    expect(document.querySelector("[data-filter-box]")?.className).toContain("size-5");
    expect(screen.getByPlaceholderText("Search stages…").className).toContain("text-[16px]");
    const footer = screen.getByTestId("filter-sheet-footer");
    expect(footer.className).toContain("sticky");
    fireEvent.click(screen.getByTestId("filter-done"));
    expect(onDone).toHaveBeenCalled();
  });
});
