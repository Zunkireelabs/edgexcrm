// @vitest-environment jsdom
//
// EDGEX-228: a text filter with a suggestion source (Applications University / Program) gets the shared
// suggestion box and starts on "contains"; a text field without a source keeps the plain box.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import type { FieldDef, FilterTree } from "@/lib/filters/types";
import { ConditionBody, type OptionContext, type SuggestionLoader } from "./condition-body";
import { defaultOperatorForField, newConditionForField } from "../condition-defaults";
import { suggestionGroups } from "@/industries/education-consultancy/features/application-tracking/lib/filter-suggestions";

class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
Element.prototype.scrollIntoView = () => {};

afterEach(cleanup);

const text = (key: string, label: string) => ({ key, label, type: "text", filterable: true, group: "Basic", source: { kind: "column", column: key } }) as unknown as FieldDef;
const UNIVERSITY = text("university", "University");
const PROGRAM = text("program", "Program");
const CITY = text("city", "City");
const EMPTY: FilterTree = { conjunction: "and", conditions: [] };

const loader: SuggestionLoader = {
  supports: (k) => k === "university" || k === "program",
  load: vi.fn(async (k: string) =>
    k === "university"
      ? [{ label: "Partner universities", items: ["University of East London", "London Metropolitan University", "Monash University"] }]
      : [{ label: "Programs", items: ["BTech in Computer Science", "MSc Data Science"] }],
  ),
};
const ctx: OptionContext = { getOptions: () => [], countSources: {}, suggestionLoader: loader };

function open(field: FieldDef, onChange = vi.fn()) {
  render(<ConditionBody field={field} conditionId="c1" tree={EMPTY} onChange={onChange} onDone={() => {}} ctx={ctx} canAdd />);
  return onChange;
}

describe("filter value suggestions (EDGEX-228)", () => {
  it.each([
    ["University", UNIVERSITY, "lon", ["University of East London", "London Metropolitan University"]],
    ["Program", PROGRAM, "bt", ["BTech in Computer Science"]],
  ])("%s value box shows suggestions", async (_name, field, typed, expected) => {
    open(field);
    const box = screen.getByRole("combobox");
    await waitFor(() => expect(loader.load).toHaveBeenCalledWith(field.key, expect.anything()));
    fireEvent.change(box, { target: { value: typed } });
    const list = await screen.findByRole("listbox");
    expect(within(list).getAllByRole("option").map((o) => o.textContent)).toEqual(expected);
  });

  it("picking a suggestion sets the condition value, with the operator defaulting to contains", async () => {
    const onChange = open(UNIVERSITY);
    expect(screen.getByTestId("filter-operator-trigger")).toHaveTextContent("contains");
    const box = screen.getByRole("combobox");
    fireEvent.change(box, { target: { value: "lon" } });
    const list = await screen.findByRole("listbox");
    fireEvent.click(within(list).getByRole("option", { name: "London Metropolitan University" }));
    expect((box as HTMLInputElement).value).toBe("London Metropolitan University");
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    const tree = onChange.mock.calls[0][0] as FilterTree;
    expect(tree.conditions[0]).toMatchObject({ field: "university", op: "contains", value: "London Metropolitan University" });
  });

  it("a text field without a source still renders a plain input, starting on the first operator", () => {
    open(CITY);
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.getByPlaceholderText("Value…")).toBeInTheDocument();
    expect(screen.getByTestId("filter-operator-trigger")).toHaveTextContent(/^is$/);
  });

  it("an existing saved \"is\" condition keeps its operator and value", () => {
    const saved: FilterTree = { conjunction: "and", conditions: [{ id: "c1", field: "university", op: "is", value: "Monash University" }] };
    render(<ConditionBody field={UNIVERSITY} conditionId="c1" tree={saved} onChange={() => {}} onDone={() => {}} ctx={ctx} canAdd />);
    expect(screen.getByTestId("filter-operator-trigger")).toHaveTextContent(/^is$/);
    expect(screen.getByRole("combobox")).toHaveValue("Monash University");
  });
});

describe("condition defaults with suggestions", () => {
  it("text + suggests → contains; text alone → is; non-text ignores it", () => {
    expect(defaultOperatorForField(UNIVERSITY, { suggests: true })).toBe("contains");
    expect(defaultOperatorForField(UNIVERSITY)).toBe("is");
    const num = { ...UNIVERSITY, type: "number" } as FieldDef;
    expect(defaultOperatorForField(num, { suggests: true })).toBe("is");
    expect(newConditionForField(UNIVERSITY, { suggests: true })).toMatchObject({ op: "contains", value: "" });
  });
});

describe("Applications suggestion groups", () => {
  it("catalog names first, then names on applications not in the catalog (case-insensitive), each sorted", () => {
    const groups = suggestionGroups(["Monash University", "Arden"], ["arden", "Legacy Uni", "", "Legacy Uni"], { catalog: "Partner universities", used: "Other" });
    expect(groups).toEqual([
      { label: "Partner universities", items: ["Arden", "Monash University"] },
      { label: "Other", items: ["Legacy Uni"] },
    ]);
  });
});
