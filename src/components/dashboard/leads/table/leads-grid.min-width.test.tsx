// @vitest-environment jsdom

// EDGEX-240: a column may carry its own minimum width (the Applications column: every chip stays in view).
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, fireEvent, cleanup } from "@testing-library/react";
import type { Lead } from "@/types/database";
import { UserIcon } from "@/components/icons";
import type { LeadColumn, LeadColumnCtx } from "../columns-registry";
import { LeadsGrid } from "./leads-grid";
import { v2For } from "./v2-columns";
import { applicationsMinWidth } from "@/industries/education-consultancy/features/application-tracking/components/lead-applications-cell";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }) }));
afterEach(cleanup);

const mk = (key: string, extra: Record<string, unknown> = {}): LeadColumn =>
  ({ key, label: key, group: "standard", renderTh: () => key, renderTd: () => "", v2: { label: key, icon: UserIcon, width: 260, cell: () => <span>x</span>, ...extra } }) as unknown as LeadColumn;
const leads = [{ id: "l1", first_name: "A", last_name: "B" }, { id: "l2", first_name: "C", last_name: "D" }] as unknown as Lead[];
const summaries = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `a${i}` }));
const ctxWith = (a: Record<string, number>) => ({ onPreviewToggle: () => {}, applicationsByLead: new Map(Object.entries(a).map(([k, n]) => [k, summaries(n)])) }) as unknown as LeadColumnCtx;

function renderGrid(opts: { widths: Record<string, number>; ctx: LeadColumnCtx; onWidthChange?: (k: string, w: number) => void; col?: LeadColumn }) {
  const apps = opts.col ?? mk("applications", { minWidth: (ls: Lead[], c: LeadColumnCtx) => applicationsMinWidth(ls.reduce((m, l) => Math.max(m, c.applicationsByLead?.get(l.id)?.length ?? 0), 0)) });
  return render(
    <LeadsGrid leads={leads} nameColumn={mk("name", { width: 150 })} columns={[apps]} ctx={opts.ctx} layout={{ keys: ["applications"], pins: [] }}
      widths={opts.widths} labels={{}} onWidthChange={opts.onWidthChange ?? (() => {})} onWidthCommit={() => {}} onLayoutChange={() => {}} onRename={() => {}}
      selectedIds={new Set()} previewedId={null} allSelected={false} someSelected={false} onToggleSelect={() => {}} onToggleSelectAll={() => {}}
      sort={{ field: "name", direction: "asc" }} onSort={() => {}} filterFieldKeys={new Set()} onFilterRequest={() => {}} total={2} counsellors={0}
      loading={false} emptyState={<div>empty</div>} />,
  );
}
const appsColWidth = (c: HTMLElement) => parseInt((c.querySelectorAll("col")[2] as HTMLElement).style.width, 10);

describe("per-column minimum width in the Leads grid (EDGEX-240)", () => {
  it("a stored too-small width is lifted to the minimum of the widest visible row: 1 vs 3 vs 5 applications", () => {
    for (const n of [1, 3, 5]) {
      const { container, unmount } = renderGrid({ widths: { applications: 70 }, ctx: ctxWith({ l1: n, l2: 1 }) });
      expect(appsColWidth(container)).toBe(applicationsMinWidth(n));
      unmount();
    }
  });
  it("a width above the minimum is kept; a column with no minimum behaves as before (60px floor only)", () => {
    expect(appsColWidth(renderGrid({ widths: { applications: 900 }, ctx: ctxWith({ l1: 3 }) }).container)).toBe(900);
    cleanup();
    expect(appsColWidth(renderGrid({ widths: { other: 1 }, col: mk("applications", {}), ctx: ctxWith({}) }).container)).toBe(260);
    cleanup();
    expect(appsColWidth(renderGrid({ widths: { applications: 10 }, col: mk("applications", {}), ctx: ctxWith({}) }).container)).toBe(60);
  });
  it("dragging below the minimum clamps to it", () => {
    const calls: Array<[string, number]> = [];
    const { container } = renderGrid({ widths: { applications: 600 }, ctx: ctxWith({ l1: 3 }), onWidthChange: (k, w) => calls.push([k, w]) });
    const grips = container.querySelectorAll('[class*="cursor-col-resize"]');
    const grip = grips[grips.length - 1] as HTMLElement; // the Applications column (after Name)
    expect(grip).toBeTruthy();
    fireEvent.mouseDown(grip, { clientX: 1000 });
    fireEvent.mouseMove(window, { clientX: 0 }); // 1000px to the left
    expect(calls.at(-1)).toEqual(["applications", applicationsMinWidth(3)]);
    fireEvent.mouseUp(window);
  });
  it("the real Applications column definition carries the minimum", () => {
    expect(v2For("applications").minWidth?.(leads, ctxWith({ l1: 5, l2: 2 }))).toBe(applicationsMinWidth(5));
    expect(v2For("applications").minWidth?.(leads, ctxWith({}))).toBe(0);
  });
});
