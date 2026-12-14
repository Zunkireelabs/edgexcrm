// @vitest-environment jsdom

// EDGEX-236 Phase 1 Part 3: segmented operator switch, new value boxes, Apply state, keyboard.
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { useState } from "react";
import { FilterConditionEditor } from "./filter-condition-editor";
import { splitOperators } from "./filter-operator-picker";
import type { FieldDef, FilterCondition } from "@/lib/filters/types";

afterEach(() => cleanup());

const F = (type: string, label: string, extra: object = {}) => ({ key: label.toLowerCase(), label, type, filterable: true, ...extra }) as unknown as FieldDef;
const TEXT = F("text", "Name");
const DATE = F("date", "Created date");
const NUM = F("number", "GPA");

function Harness({ field, start, onApply = () => {}, onCancel }: { field: FieldDef; start: FilterCondition; onApply?: (c: FilterCondition) => void; onCancel?: () => void }) {
  const [c, setC] = useState(start);
  return <FilterConditionEditor field={field} condition={c} options={[]} onChange={setC} onApply={() => onApply(c)} onCancel={onCancel} />;
}
const cond = (op: string, value?: unknown) => ({ id: "c1", field: "x", op, value }) as unknown as FilterCondition;
const radios = () => screen.getAllByRole("radio").map((r) => r.textContent?.trim());

describe("operator list per type", () => {
  it("text: contains, is, is not, is empty + More", () => {
    expect(splitOperators(TEXT).primary).toEqual(["contains", "is", "is_not", "is_empty"]);
    expect(splitOperators(TEXT).more).toEqual(["is_not_empty", "not_contains", "starts_with", "ends_with"]);
  });
  it("date: on, before, after, between; number: =, >, <, between", () => {
    expect(splitOperators(DATE).primary).toEqual(["on", "before", "after", "date_between"]);
    expect(splitOperators(NUM).primary).toEqual(["is", "gt", "lt", "between"]);
  });
  it("only ids the field allows (restricted operators)", () => {
    const f = F("text", "Name", { operators: ["is", "contains"] });
    const s = splitOperators(f);
    expect([...s.primary, ...s.more].sort()).toEqual(["contains", "is"]);
    expect(s.more).toEqual([]);
  });
  it("renders at most 4 options plus More", () => {
    render(<Harness field={TEXT} start={cond("contains", "")} />);
    expect(radios()).toEqual(["contains", "is", "is not", "is empty"]);
    expect(screen.getByTestId("filter-operator-more")).toHaveTextContent("More");
  });
  it("number shows =, >, <", () => {
    render(<Harness field={NUM} start={cond("is", 1)} />);
    expect(radios().slice(0, 3)).toEqual(["=", ">", "<"]);
  });
});

describe("value + Apply", () => {
  it("Apply is disabled until the value is valid, then applies on click and on Enter", () => {
    const onApply = vi.fn();
    render(<Harness field={TEXT} start={cond("contains", "")} onApply={onApply} />);
    const apply = screen.getByTestId("filter-apply");
    expect(apply).toBeDisabled();
    expect(apply.className).toContain("bg-[#f0f1f2]");
    const input = screen.getByPlaceholderText("Value…");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "asha" } });
    expect(apply).toBeEnabled();
    expect(apply.className).toContain("bg-[#266df0]");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0]).toMatchObject({ op: "contains", value: "asha" });
  });

  it("between renders two inputs", () => {
    render(<Harness field={DATE} start={cond("date_between", ["", ""])} />);
    expect(screen.getByLabelText("From")).toBeInTheDocument();
    expect(screen.getByLabelText("To")).toBeInTheDocument();
    expect(screen.getByText("and")).toBeInTheDocument();
  });

  it("is empty shows no field, only the muted line, and Apply is enabled", () => {
    render(<Harness field={TEXT} start={cond("is_empty")} />);
    expect(screen.queryByPlaceholderText("Value…")).toBeNull();
    expect(screen.getByText("Shows records where Name is blank.")).toBeInTheDocument();
    expect(screen.getByTestId("filter-apply")).toBeEnabled();
  });

  it("Cancel calls onCancel", () => {
    const onCancel = vi.fn();
    render(<Harness field={TEXT} start={cond("contains", "")} onCancel={onCancel} />);
    fireEvent.click(screen.getByText("Cancel"));
    expect(onCancel).toHaveBeenCalled();
  });

  it("value box has no blue glow ring (thin ring + darker focus ring)", () => {
    render(<Harness field={TEXT} start={cond("contains", "")} />);
    const cls = screen.getByPlaceholderText("Value…").className;
    expect(cls).toContain("focus:shadow-[0_0_0_1px_rgba(0,0,0,.28)]");
    expect(cls).not.toMatch(/ring-ring|focus-visible:ring/);
  });
});

describe("operator switch keyboard + More", () => {
  it("is a radiogroup; ← / → move the choice", () => {
    render(<Harness field={TEXT} start={cond("contains", "x")} />);
    expect(screen.getByRole("radiogroup", { name: "Operator" })).toBeInTheDocument();
    const checked = () => screen.getByRole("radio", { checked: true }).textContent?.trim();
    expect(checked()).toBe("contains");
    fireEvent.keyDown(screen.getByRole("radio", { checked: true }), { key: "ArrowRight" });
    expect(checked()).toBe("is");
    fireEvent.keyDown(screen.getByRole("radio", { checked: true }), { key: "ArrowLeft" });
    expect(checked()).toBe("contains");
  });

  it("an operator picked from More becomes the active pill", () => {
    render(<Harness field={TEXT} start={cond("contains", "x")} />);
    fireEvent.click(screen.getByTestId("filter-operator-more"));
    fireEvent.click(screen.getByRole("menuitem", { name: "starts with" }));
    expect(screen.getByRole("radio", { checked: true })).toHaveTextContent("starts with");
    expect(radios()).toHaveLength(5);
  });
});
