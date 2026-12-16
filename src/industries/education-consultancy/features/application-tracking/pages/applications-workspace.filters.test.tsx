// @vitest-environment jsdom

// EDGEX-283: on /applications the Board, the title count and the filter-error chip come from SERVER props, so a filter change must be a
// real router.replace (the server page runs again). A history.replaceState write leaves those props stale. Also the title explains
// the number: "190 of 239 · 49 hidden by filters". Children are mocked; no DB.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { useSyncExternalStore } from "react";

vi.mock("sonner", () => ({ toast: { error: vi.fn() } }));

// `sim.inFlight`: a router.replace whose server load has not committed yet. useSearchParams keeps the OLD url (it only moves on commit);
// window.location moves only through replaceState. That is the window in which a sort / tab click used to lose the filter.
const sim = { inFlight: false, seen: "" };
const listeners = new Set<() => void>();
const realReplace = window.history.replaceState.bind(window.history);
const notify = () => { sim.seen = window.location.search; listeners.forEach((l) => l()); };
const replaceStateSpy = vi.fn((data: unknown, unused: string, url?: string | URL | null) => {
  realReplace(data, unused, url);
  if (!sim.inFlight) notify();
});
const routerReplace = vi.fn((url: string) => {
  if (sim.inFlight) return; // load still running: nothing commits
  realReplace(null, "", url);
  notify();
});
const routerRefresh = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: routerReplace, refresh: routerRefresh, push: vi.fn() }),
  usePathname: () => "/applications",
  useSearchParams: () => {
    const search = useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, () => sim.seen, () => "");
    return new URLSearchParams(search);
  },
}));

const toolbar = vi.hoisted(() => ({
  props: null as null | { onTreeChange: (t: unknown) => void; tree: unknown; onSort: (s: string) => void; onTab: (t: string) => void; onView: (v: string) => void },
  list: null as null | { onClearFilters: () => void },
  selector: null as null | { onSelect: (id: string) => void },
}));
vi.mock("../components/applications-toolbar", () => ({ ApplicationsToolbar: (p: never) => { toolbar.props = p; return null; } }));
vi.mock("../components/applications-board", () => ({ ApplicationsBoard: () => null }));
vi.mock("../components/applications-list", () => ({ ApplicationsList: (p: never) => { toolbar.list = p; return null; }, LIST_POPOVER_COLUMNS: [] }));
vi.mock("../components/add-application-dialog", () => ({ AddApplicationDialog: () => null }));
vi.mock("../components/pipeline/application-pipeline-selector", () => ({ ApplicationPipelineSelector: (p: never) => { toolbar.selector = p; return null; } }));
vi.mock("../components/pipeline/application-pipeline-settings-modal", () => ({ ApplicationPipelineSettingsModal: () => null }));
vi.mock("../components/pipeline/create-application-pipeline-modal", () => ({ CreateApplicationPipelineModal: () => null }));
vi.mock("@/components/dashboard/leads/table/columns-popover", () => ({ ColumnsPopover: () => null }));
vi.mock("../hooks/use-empty-state-slot", () => ({ useEmptyStateSlot: () => null }));
vi.mock("../hooks/use-below-md", () => ({ useBelowMd: () => false }));

import { ApplicationsWorkspace } from "./applications-workspace";
import { FILTER_URL_DEBOUNCE_MS } from "@/lib/filters/use-advanced-filters";
import { decodeFilterTree, FILTER_PARAM } from "@/lib/filters/serialize";
import type { FilterTree } from "@/lib/filters/types";

const university: FilterTree = { conjunction: "and", conditions: [{ id: "c1", field: "university", op: "contains", value: "Oxford" }] };

type Totals = Parameters<typeof ApplicationsWorkspace>[0]["totals"];
const totals = (o: Partial<Totals> = {}): Totals => ({
  tabCounts: { all: 239, active: 200, finished: 39 } as never,
  stageTotals: {}, pipelineTotals: {}, noPipelineTotal: 0,
  facets: { counsellor: {}, stage: {}, intake: {}, country: {} },
  degraded: false,
  ...o,
});
const props = (o: { total?: number; truncated?: boolean; totals?: Partial<Totals> } = {}) => ({
  stages: [] as never,
  board: { columns: {}, total: o.total ?? 190, truncated: o.truncated ?? false } as never,
  totals: totals(o.totals),
  canManageApplications: true, teamMembers: [], role: "admin" as const, tenantId: "t1", userId: "u1",
});
const title = () => screen.getByTestId("header-count").textContent;
const fParam = () => new URLSearchParams(window.location.search).get(FILTER_PARAM);

beforeEach(() => {
  vi.useFakeTimers();
  window.history.replaceState = replaceStateSpy as never;
  sim.inFlight = false;
  realReplace(null, "", "/applications?page=2");
  sim.seen = window.location.search;
  replaceStateSpy.mockClear();
  routerReplace.mockClear();
});
afterEach(() => { cleanup(); vi.useRealTimers(); window.history.replaceState = realReplace; });

describe("Applications: a filter change reloads the server props (EDGEX-283)", () => {
  it("applying a University filter is ONE write: a replaceState then a router.replace of the same URL, with the new f and no page", () => {
    render(<ApplicationsWorkspace {...props()} />);
    act(() => toolbar.props!.onTreeChange(university));
    expect(routerReplace).not.toHaveBeenCalled(); // debounced: the tick shows at once, the write waits
    act(() => { vi.advanceTimersByTime(FILTER_URL_DEBOUNCE_MS); });
    expect(replaceStateSpy).toHaveBeenCalledTimes(1);
    expect(routerReplace).toHaveBeenCalledTimes(1);
    const [url, opts] = routerReplace.mock.calls[0] as unknown as [string, unknown];
    expect(opts).toEqual({ scroll: false });
    expect(url.startsWith("/applications?")).toBe(true);
    expect(url).not.toContain("page=");
    const decoded = decodeFilterTree(new URL(url, "http://x").searchParams.get(FILTER_PARAM)!);
    expect(decoded.ok && decoded.tree.conditions[0]).toMatchObject({ field: "university", value: "Oxford" });
    expect(fParam()).not.toBeNull();
  });
});

describe("Applications: a click while a filter's server load is running keeps the filter (EDGEX-283)", () => {
  const lastUrl = () => new URL(routerReplace.mock.calls.at(-1)![0] as string, "http://x").searchParams;
  const applyAndLoad = () => {
    render(<ApplicationsWorkspace {...props()} />);
    sim.inFlight = true; // the filter's router.replace is on its way; useSearchParams still shows the old URL
    act(() => toolbar.props!.onTreeChange(university));
    act(() => { vi.advanceTimersByTime(FILTER_URL_DEBOUNCE_MS); });
    expect(new URLSearchParams(sim.seen).get(FILTER_PARAM)).toBeNull(); // the hook's own searchParams is stale, as in the browser
    expect(fParam()).not.toBeNull(); // but the live URL has it
    routerReplace.mockClear();
  };

  it("sort, tab and view keep f", () => {
    applyAndLoad();
    act(() => toolbar.props!.onSort("university:asc"));
    expect(lastUrl().get("sort")).toBe("university:asc");
    expect(lastUrl().get(FILTER_PARAM)).not.toBeNull();
    act(() => toolbar.props!.onTab("active"));
    expect(lastUrl().get("tab")).toBe("active");
    expect(lastUrl().get(FILTER_PARAM)).not.toBeNull();
    act(() => toolbar.props!.onView("list"));
    expect(lastUrl().get("view")).toBe("list");
    expect(lastUrl().get(FILTER_PARAM)).not.toBeNull();
  });

  it("a pipeline switch keeps the filter (it only drops a Stage condition)", () => {
    applyAndLoad();
    act(() => toolbar.selector!.onSelect("p2"));
    expect(lastUrl().get("pipeline")).toBe("p2");
    const f = lastUrl().get(FILTER_PARAM)!;
    const decoded = decodeFilterTree(f);
    expect(decoded.ok && decoded.tree.conditions[0]).toMatchObject({ field: "university", value: "Oxford" });
  });

  it("a tick that is still pending when sort is clicked: both are kept", () => {
    render(<ApplicationsWorkspace {...props()} />);
    act(() => toolbar.props!.onTreeChange(university)); // no debounce wait
    act(() => toolbar.props!.onSort("university:asc"));
    expect(lastUrl().get("sort")).toBe("university:asc");
    expect(lastUrl().get(FILTER_PARAM)).not.toBeNull();
  });

  it("Clear filters right after a filter leaves no f, q, tab or page", () => {
    realReplace(null, "", "/applications?view=list&q=ox&tab=active&page=2"); sim.seen = window.location.search;
    render(<ApplicationsWorkspace {...props()} />);
    act(() => { vi.advanceTimersByTime(1); }); // list prefs are read after mount
    sim.inFlight = true;
    act(() => toolbar.props!.onTreeChange(university));
    act(() => toolbar.list!.onClearFilters());
    const u = lastUrl();
    expect([FILTER_PARAM, "q", "tab", "page"].map((k) => u.get(k))).toEqual([null, null, null, null]);
    expect(u.get("view")).toBe("list");
  });
});

describe("Applications title count (EDGEX-283)", () => {
  const withFilter = () => { realReplace(null, "", "/applications?q=oxford"); sim.seen = window.location.search; };
  it("filtered: '190 of 239 · 49 hidden by filters'", () => {
    withFilter();
    render(<ApplicationsWorkspace {...props()} />);
    expect(title()).toBe("190 of 239 · 49 hidden by filters");
  });
  it("no filter: just the number", () => {
    realReplace(null, "", "/applications"); sim.seen = "";
    render(<ApplicationsWorkspace {...props({ total: 239 })} />);
    expect(title()).toBe("239");
  });
  it("nothing hidden: '239 of 239', no 'hidden' part", () => {
    withFilter();
    render(<ApplicationsWorkspace {...props({ total: 239 })} />);
    expect(title()).toBe("239 of 239");
  });
  it("totals degraded (tab counts unknown): the number only", () => {
    withFilter();
    render(<ApplicationsWorkspace {...props({ totals: { tabCounts: null, degraded: true } })} />);
    expect(title()).toBe("190");
  });
  it("a truncated read: lower bounds keep their '+', no 'hidden' part", () => {
    withFilter();
    render(<ApplicationsWorkspace {...props({ truncated: true })} />);
    expect(title()).toBe("190+ of 239");
    cleanup();
    render(<ApplicationsWorkspace {...props({ totals: { truncated: true } })} />);
    expect(title()).toBe("190 of 239+");
  });
});
