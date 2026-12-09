// @vitest-environment jsdom

// EDGEX-227: Leads and Applications are sister list pages with ONE frame (list-page-frame.ts). These tests fail if
// either page stops using the shared constants, so their spacing can't drift apart silently.

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

import { LIST_PAGE_FRAME } from "./list-page-frame";
import { cn } from "@/lib/utils";
import { ApplicationsToolbar, type ApplicationsToolbarProps } from "@/industries/education-consultancy/features/application-tracking/components/applications-toolbar";
import { GridPagination } from "./leads/table/grid-pagination";

const src = (rel: string) => readFileSync(path.join(process.cwd(), "src", rel), "utf8");
const tokens = (cls: string) => cls.split(/\s+/).filter(Boolean);
/** Every class of `shared` is on the element (the page may add max-md: phone overrides after it). */
const expectFrame = (el: HTMLElement, shared: string) => {
  for (const t of tokens(shared)) expect(el.classList.contains(t), `${t} missing on ${el.dataset.testid ?? el.tagName}`).toBe(true);
};

function setDesktop() {
  Object.defineProperty(window, "matchMedia", {
    configurable: true, writable: true,
    value: () => ({ matches: false, media: "", addEventListener: () => {}, removeEventListener: () => {} }),
  });
}

function toolbarProps(o: Partial<ApplicationsToolbarProps> = {}): ApplicationsToolbarProps {
  return {
    tab: "all", tabCounts: { all: 72, mine: 3, stuck: 0 }, onTab: vi.fn(), q: "", onSearch: vi.fn(),
    sort: "time_in_stage" as ApplicationsToolbarProps["sort"], onSort: vi.fn(), fields: [], tree: { conjunction: "and", conditions: [] },
    onTreeChange: vi.fn(), optionCtx: { getOptions: () => [], countSources: {} }, mostUsedKeys: [], filterError: null,
    columnWidth: "wide", onColumnWidth: vi.fn(), view: "list", onView: vi.fn(), ...o,
  };
}

beforeAll(() => {
  (Element.prototype as unknown as { scrollIntoView: () => void }).scrollIntoView = () => {};
  setDesktop();
});
afterEach(() => cleanup());

describe("list-page frame: the values are Leads' (the reference)", () => {
  it("title row, tabs row, toolbar row, body and board inset", () => {
    expect(LIST_PAGE_FRAME.titleRow).toBe("flex min-h-[52px] items-center py-2 pl-4 pr-3");
    expect(LIST_PAGE_FRAME.tabsRow).toBe("flex h-10 items-center gap-0.5 border-b border-ds-border px-3");
    expect(LIST_PAGE_FRAME.toolbarRow).toBe("flex min-h-12 flex-wrap items-center gap-2 py-1.5 pl-4 pr-3");
    expect(LIST_PAGE_FRAME.body).toBe("relative flex min-h-0 flex-1 flex-col overflow-hidden bg-ds-surface");
    expect(LIST_PAGE_FRAME.boardTop).toBe("pt-3");
    expect(LIST_PAGE_FRAME.boardInsetX).toBe("pl-3");
    // The body has no horizontal padding and no top gap: the List table is flush under the toolbar.
    expect(LIST_PAGE_FRAME.body).not.toMatch(/\b(p|px|pl|pr|pt|mx|mt)-/);
    expect(LIST_PAGE_FRAME.toolbarRow).not.toContain("border-b");
  });
});

describe("Applications renders the shared frame", () => {
  it("tabs row, tab + active underline, and the search/sort/filter row (no divider of its own on desktop)", () => {
    render(<ApplicationsToolbar {...toolbarProps()} />);
    expectFrame(screen.getByTestId("applications-tabs-row"), LIST_PAGE_FRAME.tabsRow);
    expectFrame(screen.getByTestId("applications-tab-all"), cn(LIST_PAGE_FRAME.tab, LIST_PAGE_FRAME.tabActive)); // as Leads: cn(TAB, TAB_ACTIVE)
    expectFrame(screen.getByTestId("applications-tab-mine"), LIST_PAGE_FRAME.tab);
    expect(screen.getByTestId("applications-tab-mine").classList.contains("after:bg-ds-ink")).toBe(false);
    const row = screen.getByTestId("applications-toolbar-row");
    expectFrame(row, LIST_PAGE_FRAME.toolbarRow);
    // Only the phone keeps a line under it (max-md:), never desktop.
    expect([...row.classList].filter((c) => c.startsWith("border"))).toEqual([]);
    expect(row.classList.contains("max-md:border-b")).toBe(true);
  });

  it("the workspace uses the shared title row, body, board top and board inset", () => {
    const ws = src("industries/education-consultancy/features/application-tracking/pages/applications-workspace.tsx");
    for (const k of ["titleRow", "body", "boardTop", "boardInsetX"]) expect(ws).toContain(`LIST_PAGE_FRAME.${k}`);
    expect(ws).not.toContain("gap-3 max-md:gap-0"); // the old gap between header, toolbar and table
    expect(ws).not.toContain("-mx-0");
  });

  it("the footer is Leads' footer (12px each side), no 16px variant", () => {
    render(<GridPagination total={100} start={0} end={25} page={1} totalPages={4} pageSize={25} onPage={() => {}} onPageSize={() => {}} />);
    const foot = screen.getByTestId("leads-showing").parentElement!;
    expect(foot.classList.contains("px-3")).toBe(true);
    expect(foot.classList.contains("pl-4")).toBe(false);
    expect(src("industries/education-consultancy/features/application-tracking/components/applications-list.tsx")).not.toContain("padLeft16");
  });
});

describe("Leads uses the same constants", () => {
  it("toolbar rows, tabs and bodies come from LIST_PAGE_FRAME", () => {
    const toolbar = src("components/dashboard/leads/toolbar/leads-toolbar.tsx");
    for (const k of ["titleRow", "tabsRow", "toolbarRow"]) expect(toolbar).toContain(`className={LIST_PAGE_FRAME.${k}}`);
    const tabs = src("components/dashboard/leads/toolbar/view-tabs.tsx");
    for (const k of ["tab", "tabActive", "tabCount"]) expect(tabs).toContain(`LIST_PAGE_FRAME.${k};`);
    const table = src("components/dashboard/leads-table.tsx");
    expect(table).toContain("className={LIST_PAGE_FRAME.body} data-testid=\"leads-list-body\"");
    expect(table).toContain("className={`${LIST_PAGE_FRAME.body} ${LIST_PAGE_FRAME.boardTop}`} data-testid=\"leads-board-body\"");
  });

  it("the Leads board draws the same 12px column inset (KanbanBoard's scroller)", () => {
    const board = src("components/pipeline/KanbanBoard.tsx");
    expect(board).toContain(`overflow-x-auto pb-4 ${LIST_PAGE_FRAME.boardInsetX} h-full`);
  });

  it("both pages run edge to edge in the main card on desktop (the shell's p-4 is off)", () => {
    const shell = src("components/dashboard/shell.tsx");
    expect(shell).toContain('pathname === "/leads"');
    expect(shell).toContain('const isListFrameDesktopBleed = pathname === "/applications"');
    expect(shell).toContain('isListFrameDesktopBleed ? "max-md:p-4 mr-3 mb-3"');
  });
});
