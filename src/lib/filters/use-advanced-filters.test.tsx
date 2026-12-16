// @vitest-environment jsdom

// EDGEX-239: a tick shows at once, a burst of ticks is ONE URL write ~500ms after the last (history.replaceState, no router
// round-trip), closing the popover / unmount / removals flush immediately, and a consumer reading the URL tree refetches after it.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act, cleanup, renderHook, render } from "@testing-library/react";
import { useEffect, useSyncExternalStore } from "react";

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }));
vi.mock("sonner", () => ({ toast: { error: toastError } }));

// A stand-in for Next's patched history: replaceState updates window.location AND notifies useSearchParams (Next dispatches
// ACTION_RESTORE for the same purpose). router.replace is used ONLY for `navigate` writes (EDGEX-259) and `serverProps` hooks (EDGEX-283); every other write
// must stay on replaceState, which the tests below pin.
const listeners = new Set<() => void>();
const realReplace = window.history.replaceState.bind(window.history);
const replaceSpy = vi.fn((data: unknown, unused: string, url?: string | URL | null) => {
  realReplace(data, unused, url);
  listeners.forEach((l) => l());
});
const routerReplace = vi.fn((url: string) => {
  realReplace(null, "", url);
  listeners.forEach((l) => l());
});
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: routerReplace }),
  usePathname: () => "/leads",
  useSearchParams: () => {
    const search = useSyncExternalStore(
      (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
      () => window.location.search,
      () => "",
    );
    return new URLSearchParams(search);
  },
}));

import { useAdvancedFilters, FILTER_URL_DEBOUNCE_MS, flushPendingFilters } from "./use-advanced-filters";
import { decodeFilterTree, encodeFilterTree, FILTER_PARAM, MAX_ENCODED_LEN } from "./serialize";
import { EMPTY_TREE, type FieldRegistry, type FilterTree } from "./types";

const registry = { form: { key: "form" } } as unknown as FieldRegistry;
const tree = (...values: string[]): FilterTree => ({ conjunction: "and", conditions: [{ id: "c1", field: "form", op: "is_any_of", value: values }] });
const urlF = () => new URLSearchParams(window.location.search).get(FILTER_PARAM);

beforeEach(() => {
  vi.useFakeTimers();
  window.history.replaceState = replaceSpy as never;
  realReplace(null, "", "/leads");
  replaceSpy.mockClear();
  routerReplace.mockClear();
  toastError.mockClear();
});
afterEach(() => { cleanup(); vi.useRealTimers(); window.history.replaceState = realReplace; });

describe("useAdvancedFilters: instant tick + one debounced URL write (EDGEX-239)", () => {
  it("a tick shows in displayTree synchronously, before any URL write, with no router round-trip", () => {
    const { result } = renderHook(() => useAdvancedFilters(registry));
    const t0 = performance.now();
    act(() => result.current.setTree(tree("a")));
    const ms = performance.now() - t0;
    expect(result.current.displayTree.conditions[0].value).toEqual(["a"]); // ticked at once
    expect(result.current.tree).toEqual(EMPTY_TREE); // data code still sees the URL tree
    expect(replaceSpy).not.toHaveBeenCalled();
    expect(urlF()).toBeNull();
    console.info(`[EDGEX-239] click -> displayTree updated in ${ms.toFixed(2)}ms (jsdom)`);
  });

  it("3 quick ticks = exactly ONE URL write, 500ms after the last, carrying all 3 values", () => {
    const { result } = renderHook(() => useAdvancedFilters(registry));
    act(() => result.current.setTree(tree("a")));
    act(() => { vi.advanceTimersByTime(300); });
    act(() => result.current.setTree(tree("a", "b")));
    act(() => { vi.advanceTimersByTime(300); });
    act(() => result.current.setTree(tree("a", "b", "c")));
    act(() => { vi.advanceTimersByTime(FILTER_URL_DEBOUNCE_MS - 1); });
    expect(replaceSpy).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    const written = decodeFilterTree(urlF()!);
    expect(written.ok && written.tree.conditions[0].value).toEqual(["a", "b", "c"]);
    expect(urlF()).toBe(encodeFilterTree(tree("a", "b", "c"))); // URL <-> tree stays byte-identical
    expect(result.current.tree.conditions[0].value).toEqual(["a", "b", "c"]); // the URL tree caught up: data code sees it once
  });

  it("EDGEX-244: the URL write passes null state, never Next's own __NA entry (Next ignores a replaceState carrying __NA, so useSearchParams stays stale)", () => {
    realReplace({ __NA: true }, "", "/leads"); // what Next leaves in history.state
    const { result } = renderHook(() => useAdvancedFilters(registry));
    act(() => result.current.setTree(tree("a")));
    act(() => { vi.advanceTimersByTime(FILTER_URL_DEBOUNCE_MS); });
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(replaceSpy.mock.calls[0][0]).toBeNull();
  });

  it("closing the popover (flushPendingFilters) writes at once", () => {
    const { result } = renderHook(() => useAdvancedFilters(registry));
    act(() => result.current.setTree(tree("a", "b")));
    act(() => flushPendingFilters());
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(result.current.tree.conditions[0].value).toEqual(["a", "b"]);
    act(() => { vi.advanceTimersByTime(2000); });
    expect(replaceSpy).toHaveBeenCalledTimes(1); // the timer does not write a second time
  });

  it("unmount flushes a pending pick (never lost)", () => {
    const { result, unmount } = renderHook(() => useAdvancedFilters(registry));
    act(() => result.current.setTree(tree("a")));
    unmount();
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(urlF()).toBe(encodeFilterTree(tree("a")));
  });

  it("a removal and Clear write immediately; an emptied tree drops ?f", () => {
    const { result } = renderHook(() => useAdvancedFilters(registry));
    act(() => result.current.setTree(tree("a")));
    act(() => flushPendingFilters());
    replaceSpy.mockClear();
    act(() => result.current.clear());
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(urlF()).toBeNull();
    expect(result.current.displayTree).toEqual(EMPTY_TREE);
  });

  it("a pick that would overflow the link does not tick, shows the toast, writes nothing", () => {
    const { result } = renderHook(() => useAdvancedFilters(registry));
    const huge = Array.from({ length: Math.ceil(MAX_ENCODED_LEN / 4) }, (_, i) => `value-number-${i}-xxxxxxxx`);
    act(() => result.current.setTree(tree(...huge)));
    expect(toastError).toHaveBeenCalledTimes(1);
    expect(result.current.displayTree).toEqual(EMPTY_TREE);
    act(() => { vi.advanceTimersByTime(2000); });
    expect(replaceSpy).not.toHaveBeenCalled();
  });

  it("deleteParams (scope params like list/page) go out in the same single write", () => {
    realReplace(null, "", "/leads?list=abc&page=3");
    const { result } = renderHook(() => useAdvancedFilters(registry));
    act(() => result.current.setTree(tree("a"), { deleteParams: ["list", "page"] }));
    act(() => { vi.advanceTimersByTime(FILTER_URL_DEBOUNCE_MS); });
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(window.location.search).not.toContain("list=");
    expect(window.location.search).not.toContain("page=");
    expect(urlF()).toBe(encodeFilterTree(tree("a")));
  });

  it("ticks and scope deletes without `navigate` never use the router (instant path stays replaceState)", () => {
    realReplace(null, "", "/leads?list=abc");
    const { result } = renderHook(() => useAdvancedFilters(registry));
    act(() => result.current.setTree(tree("a"), { deleteParams: ["list"] }));
    act(() => { vi.advanceTimersByTime(FILTER_URL_DEBOUNCE_MS); });
    expect(routerReplace).not.toHaveBeenCalled();
    expect(replaceSpy).toHaveBeenCalledTimes(1);
  });

  it("EDGEX-259: `navigate` (leaving a locked ?list tab) is ONE immediate router.replace, list dropped, f written", () => {
    realReplace(null, "", "/leads?list=applications");
    const { result } = renderHook(() => useAdvancedFilters(registry));
    act(() => result.current.setTree(tree("a"), { deleteParams: ["list"], navigate: true }));
    expect(routerReplace).toHaveBeenCalledTimes(1); // no debounce wait
    expect(routerReplace).toHaveBeenCalledWith(`/leads?${FILTER_PARAM}=${encodeURIComponent(encodeFilterTree(tree("a")))}`, { scroll: false });
    expect(replaceSpy).not.toHaveBeenCalled();
    expect(window.location.search).not.toContain("list=");
    expect(result.current.tree).toEqual(tree("a"));
  });

  it("EDGEX-259: `navigate` with an empty tree (× on the only chip) lands on the bare page", () => {
    realReplace(null, "", "/leads?list=applications");
    const { result } = renderHook(() => useAdvancedFilters(registry));
    act(() => result.current.setTree(EMPTY_TREE, { deleteParams: ["list"], navigate: true }));
    expect(routerReplace).toHaveBeenCalledWith("/leads", { scroll: false });
  });

  it("a consumer that fetches from the URL tree (Leads does; Applications reads server props, see serverProps below) refetches once per burst, after the write", () => {
    const fetcher = vi.fn();
    const api = { current: null as ReturnType<typeof useAdvancedFilters> | null };
    function Consumer({ onHook }: { onHook: (h: ReturnType<typeof useAdvancedFilters>) => void }) {
      const h = useAdvancedFilters(registry);
      useEffect(() => { onHook(h); });
      // same shape as leads-table's fetch effect and the Applications board fetch: keyed on the URL tree
      useEffect(() => { fetcher(encodeFilterTree(h.tree)); }, [h.tree]);
      return null;
    }
    render(<Consumer onHook={(h) => { api.current = h; }} />);
    expect(fetcher).toHaveBeenCalledTimes(1); // initial
    act(() => api.current!.setTree(tree("a")));
    act(() => api.current!.setTree(tree("a", "b")));
    act(() => api.current!.setTree(tree("a", "b", "c")));
    expect(fetcher).toHaveBeenCalledTimes(1); // nothing refetched per tick
    act(() => { vi.advanceTimersByTime(FILTER_URL_DEBOUNCE_MS); });
    expect(fetcher).toHaveBeenCalledTimes(2); // ONE refetch for the burst
    expect(fetcher).toHaveBeenLastCalledWith(encodeFilterTree(tree("a", "b", "c")));
  });

  it("if the URL never catches up (useSearchParams does not change after replaceState) the pick still shows and a later setTree still works", () => {
    // Make the history write a no-op for the router: location changes but nobody is notified.
    replaceSpy.mockImplementation((data: unknown, unused: string, url?: string | URL | null) => { realReplace(data, unused, url); });
    const { result } = renderHook(() => useAdvancedFilters(registry));
    act(() => result.current.setTree(tree("a")));
    act(() => { vi.advanceTimersByTime(FILTER_URL_DEBOUNCE_MS); });
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(result.current.displayTree.conditions[0].value).toEqual(["a"]); // not stuck empty, not lost
    act(() => result.current.setTree(tree("a", "b")));
    expect(result.current.displayTree.conditions[0].value).toEqual(["a", "b"]);
    act(() => { vi.advanceTimersByTime(FILTER_URL_DEBOUNCE_MS); });
    expect(replaceSpy).toHaveBeenCalledTimes(2); // a later edit is written normally
    expect(urlF()).toBe(encodeFilterTree(tree("a", "b")));
  });
});

describe("useAdvancedFilters: serverProps (EDGEX-283)", () => {
  const hook = () => renderHook(() => useAdvancedFilters(registry, null, { serverProps: true }));
  const urlOf = (t: FilterTree) => `/leads?${FILTER_PARAM}=${encodeURIComponent(encodeFilterTree(t))}`;

  it("a burst of ticks is ONE write ~500ms after the last: one replaceState then one router.replace of the same URL; ticks show at once", () => {
    realReplace(null, "", "/leads?page=3");
    const { result } = hook();
    act(() => result.current.setTree(tree("a"), { deleteParams: ["page"] }));
    expect(result.current.displayTree).toEqual(tree("a"));
    act(() => { vi.advanceTimersByTime(300); });
    act(() => result.current.setTree(tree("a", "b"), { deleteParams: ["page"] }));
    act(() => { vi.advanceTimersByTime(FILTER_URL_DEBOUNCE_MS - 1); });
    expect(routerReplace).not.toHaveBeenCalled();
    expect(replaceSpy).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(routerReplace).toHaveBeenCalledTimes(1);
    expect(replaceSpy).toHaveBeenCalledWith(null, "", urlOf(tree("a", "b")));
    expect(routerReplace).toHaveBeenCalledWith(urlOf(tree("a", "b")), { scroll: false });
    // replaceState first: the live URL is right while the server load of the router.replace is still running
    expect(replaceSpy.mock.invocationCallOrder[0]).toBeLessThan(routerReplace.mock.invocationCallOrder[0]);
    expect(result.current.tree).toEqual(tree("a", "b"));
  });

  it("a removal is written at once (replaceState, then router.replace)", () => {
    const { result } = hook();
    act(() => result.current.setTree(tree("a", "b"), { immediate: true }));
    routerReplace.mockClear();
    replaceSpy.mockClear();
    act(() => result.current.setTree(EMPTY_TREE));
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(routerReplace).toHaveBeenCalledTimes(1);
    expect(routerReplace).toHaveBeenCalledWith("/leads", { scroll: false });
  });

  it("unmounting with a pending tick writes nothing and does not navigate (it would pull the person back to the page)", () => {
    const { result, unmount } = hook();
    act(() => result.current.setTree(tree("a")));
    unmount();
    act(() => { vi.advanceTimersByTime(FILTER_URL_DEBOUNCE_MS * 2); });
    expect(routerReplace).not.toHaveBeenCalled();
    expect(replaceSpy).not.toHaveBeenCalled();
    expect(urlF()).toBeNull();
  });

  it("flushPendingFilters (popover closed) writes the pending tick now", () => {
    const { result } = hook();
    act(() => result.current.setTree(tree("a")));
    act(() => flushPendingFilters());
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(routerReplace).toHaveBeenCalledTimes(1);
  });

  it("per-call `navigate` stays router.replace only (no replaceState)", () => {
    const { result } = hook();
    act(() => result.current.setTree(tree("a"), { navigate: true }));
    expect(routerReplace).toHaveBeenCalledTimes(1);
    expect(replaceSpy).not.toHaveBeenCalled();
  });
});
