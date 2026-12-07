// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { ViewToggle } from "./view-toggle";
import { ApplicationsToolbar, type ApplicationsToolbarProps } from "@/industries/education-consultancy/features/application-tracking/components/applications-toolbar";

// EDGEX-216 step A: the Board | List toggle was extracted from the Applications toolbar. These are the exact
// markup strings the toolbar rendered BEFORE the extraction (captured from the old code), so any drift fails.
const BASELINE: Record<"board" | "list", string> = {
  "board": "<span role=\"group\" aria-label=\"View\" class=\"inline-flex gap-0.5 rounded-[10px] bg-ds-hover p-0.5\"><button type=\"button\" title=\"Board\" aria-label=\"Board\" aria-pressed=\"true\" data-testid=\"view-board-phone\" class=\"inline-flex h-7 w-[34px] items-center justify-center rounded-[8px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ds-ghost bg-ds-surface text-ds-ink shadow-[0_1px_2px_rgba(0,0,0,.06),0_0_0_1px_rgba(0,0,0,.06)]\"><svg viewBox=\"0 0 24 24\" class=\"size-[15px]\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.6\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><rect x=\"3\" y=\"4\" width=\"5\" height=\"16\" rx=\"1.5\"></rect><rect x=\"10\" y=\"4\" width=\"5\" height=\"11\" rx=\"1.5\"></rect><rect x=\"17\" y=\"4\" width=\"4\" height=\"7\" rx=\"1.5\"></rect></svg></button><button type=\"button\" title=\"List\" aria-label=\"List\" aria-pressed=\"false\" data-testid=\"view-list-phone\" class=\"inline-flex h-7 w-[34px] items-center justify-center rounded-[8px] text-ds-muted transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ds-ghost\"><svg viewBox=\"0 0 24 24\" class=\"size-[15px]\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.6\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M4 6h16M4 12h16M4 18h16\"></path></svg></button></span>\n<span class=\"inline-flex rounded-ds-sm bg-ds-hover p-0.5 gap-0.5 max-md:hidden\" role=\"group\" aria-label=\"View\"><button type=\"button\" aria-pressed=\"true\" data-testid=\"view-board\" class=\"inline-flex h-[26px] min-w-7 items-center justify-center gap-1.5 rounded-[6px] px-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ds-ghost bg-ds-surface text-ds-ink shadow-[0_1px_2px_rgba(0,0,0,.06),inset_0_0_0_1px_var(--ds-border)]\"><svg viewBox=\"0 0 24 24\" class=\"size-4\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><rect x=\"3\" y=\"4\" width=\"5\" height=\"16\" rx=\"1.5\"></rect><rect x=\"10\" y=\"4\" width=\"5\" height=\"11\" rx=\"1.5\"></rect><rect x=\"17\" y=\"4\" width=\"4\" height=\"7\" rx=\"1.5\"></rect></svg>Board</button><button type=\"button\" aria-pressed=\"false\" data-testid=\"view-list\" class=\"inline-flex h-[26px] min-w-7 items-center justify-center gap-1.5 rounded-[6px] px-2 text-sm font-medium text-ds-muted transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ds-ghost\"><svg viewBox=\"0 0 24 24\" class=\"size-4\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M4 6h16M4 12h16M4 18h16\"></path></svg>List</button></span>",
  "list": "<span role=\"group\" aria-label=\"View\" class=\"inline-flex gap-0.5 rounded-[10px] bg-ds-hover p-0.5\"><button type=\"button\" title=\"Board\" aria-label=\"Board\" aria-pressed=\"false\" data-testid=\"view-board-phone\" class=\"inline-flex h-7 w-[34px] items-center justify-center rounded-[8px] text-ds-muted transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ds-ghost\"><svg viewBox=\"0 0 24 24\" class=\"size-[15px]\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.6\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><rect x=\"3\" y=\"4\" width=\"5\" height=\"16\" rx=\"1.5\"></rect><rect x=\"10\" y=\"4\" width=\"5\" height=\"11\" rx=\"1.5\"></rect><rect x=\"17\" y=\"4\" width=\"4\" height=\"7\" rx=\"1.5\"></rect></svg></button><button type=\"button\" title=\"List\" aria-label=\"List\" aria-pressed=\"true\" data-testid=\"view-list-phone\" class=\"inline-flex h-7 w-[34px] items-center justify-center rounded-[8px] transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ds-ghost bg-ds-surface text-ds-ink shadow-[0_1px_2px_rgba(0,0,0,.06),0_0_0_1px_rgba(0,0,0,.06)]\"><svg viewBox=\"0 0 24 24\" class=\"size-[15px]\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.6\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M4 6h16M4 12h16M4 18h16\"></path></svg></button></span>\n<span class=\"inline-flex rounded-ds-sm bg-ds-hover p-0.5 gap-0.5 max-md:hidden\" role=\"group\" aria-label=\"View\"><button type=\"button\" aria-pressed=\"false\" data-testid=\"view-board\" class=\"inline-flex h-[26px] min-w-7 items-center justify-center gap-1.5 rounded-[6px] px-2 text-sm font-medium text-ds-muted transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ds-ghost\"><svg viewBox=\"0 0 24 24\" class=\"size-4\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><rect x=\"3\" y=\"4\" width=\"5\" height=\"16\" rx=\"1.5\"></rect><rect x=\"10\" y=\"4\" width=\"5\" height=\"11\" rx=\"1.5\"></rect><rect x=\"17\" y=\"4\" width=\"4\" height=\"7\" rx=\"1.5\"></rect></svg>Board</button><button type=\"button\" aria-pressed=\"true\" data-testid=\"view-list\" class=\"inline-flex h-[26px] min-w-7 items-center justify-center gap-1.5 rounded-[6px] px-2 text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ds-ghost bg-ds-surface text-ds-ink shadow-[0_1px_2px_rgba(0,0,0,.06),inset_0_0_0_1px_var(--ds-border)]\"><svg viewBox=\"0 0 24 24\" class=\"size-4\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.8\" stroke-linecap=\"round\" stroke-linejoin=\"round\" aria-hidden=\"true\"><path d=\"M4 6h16M4 12h16M4 18h16\"></path></svg>List</button></span>"
};

beforeAll(() => {
  Object.defineProperty(window, "matchMedia", { configurable: true, writable: true, value: () => ({ matches: false, media: "", addEventListener: () => {}, removeEventListener: () => {} }) });
  (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
});
afterEach(() => cleanup());

const toolbarProps = (view: "board" | "list"): Record<string, unknown> =>
  ({ tab: "all", tabCounts: null, onTab: vi.fn(), q: "", onSearch: vi.fn(), sort: "stage", onSort: vi.fn(), fields: [], tree: { conjunction: "and", conditions: [] }, onTreeChange: vi.fn(), optionCtx: { getOptions: () => [], countSources: {} }, mostUsedKeys: [], filterError: null, columnWidth: "wide", onColumnWidth: vi.fn(), view, onView: vi.fn() });

describe("Applications toolbar markup is identical after the ViewToggle extraction", () => {
  for (const view of ["board", "list"] as const) {
    it(`view=${view}: the phone and desktop toggles render the same HTML as before`, () => {
      const { container } = render(<ApplicationsToolbar {...(toolbarProps(view) as unknown as ApplicationsToolbarProps)} />);
      const html = Array.from(container.querySelectorAll('[role="group"][aria-label="View"]')).map((e) => e.outerHTML).join("\n");
      expect(html).toBe(BASELINE[view]);
    });
  }
});

describe("ViewToggle", () => {
  it("desktop: Board and List buttons, aria-pressed follows value, onChange fires with the clicked view", () => {
    const onChange = vi.fn();
    render(<ViewToggle value="board" onChange={onChange} />);
    expect(screen.getByTestId("view-board")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("view-list")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("view-board")).toHaveTextContent("Board");
    expect(screen.getByTestId("view-list")).toHaveTextContent("List");
    fireEvent.click(screen.getByTestId("view-list"));
    expect(onChange).toHaveBeenCalledWith("list");
    fireEvent.click(screen.getByTestId("view-board"));
    expect(onChange).toHaveBeenLastCalledWith("board");
  });
  it("list value flips the pressed state", () => {
    render(<ViewToggle value="list" onChange={vi.fn()} />);
    expect(screen.getByTestId("view-list")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("view-board")).toHaveAttribute("aria-pressed", "false");
  });
  it("compact: icon-only buttons with labels and the -phone test ids", () => {
    const onChange = vi.fn();
    render(<ViewToggle value="list" onChange={onChange} compact />);
    expect(screen.getByTestId("view-list-phone")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Board" })).toHaveAttribute("title", "Board");
    expect(screen.getByTestId("view-board-phone")).toHaveTextContent("");
    fireEvent.click(screen.getByTestId("view-board-phone"));
    expect(onChange).toHaveBeenCalledWith("board");
  });
  it("className lands on the desktop group (Applications passes max-md:hidden)", () => {
    const { container } = render(<ViewToggle value="board" onChange={vi.fn()} className="max-md:hidden" />);
    expect(container.firstElementChild).toHaveClass("max-md:hidden");
  });
});
