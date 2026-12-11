// @vitest-environment jsdom
// EDGEX-256: the 5 lists are fetched once per tab and shared by every mounted instance.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";
import { useEduTaxonomy, invalidateEduTaxonomy, __resetEduTaxonomyForTests } from "./use-edu-taxonomy";

const NAMES: Record<string, string[]> = {
  "/api/v1/countries": ["Canada"],
  "/api/v1/courses": ["Nursing"],
  "/api/v1/study-levels": ["Masters"],
  "/api/v1/intake-months": ["September"],
  "/api/v1/intake-years": ["2027"],
};
let fetchMock: ReturnType<typeof vi.fn>;
let respond: (url: string) => Promise<Response>;
const ok = (names: string[]) => Promise.resolve(new Response(JSON.stringify({ data: names.map((name) => ({ name })) })));

beforeEach(() => {
  __resetEduTaxonomyForTests();
  respond = (url) => ok(NAMES[url]);
  fetchMock = vi.fn((url: string) => respond(url));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers(); });

describe("useEduTaxonomy sharing", () => {
  it("3 hooks mounted together = 5 fetches in total, and all three get the data", async () => {
    const hooks = [1, 2, 3].map(() => renderHook(() => useEduTaxonomy()));
    await waitFor(() => hooks.forEach((h) => expect(h.result.current.loading).toBe(false)));
    expect(fetchMock).toHaveBeenCalledTimes(5);
    hooks.forEach((h) => expect(h.result.current.destinations).toEqual(["Canada"]));
  });

  it("a later mount within 5 minutes reuses the lists; after 5 minutes it refetches", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const first = renderHook(() => useEduTaxonomy());
    await waitFor(() => expect(first.result.current.loading).toBe(false));
    renderHook(() => useEduTaxonomy());
    expect(fetchMock).toHaveBeenCalledTimes(5);
    vi.setSystemTime(Date.now() + 5 * 60 * 1000 + 1);
    renderHook(() => useEduTaxonomy());
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(10));
  });

  it("invalidateEduTaxonomy refetches once and every mounted instance shows the new data", async () => {
    const hooks = [1, 2, 3].map(() => renderHook(() => useEduTaxonomy()));
    await waitFor(() => hooks.forEach((h) => expect(h.result.current.loading).toBe(false)));
    NAMES["/api/v1/countries"] = ["Canada", "Australia"];
    await act(async () => { await invalidateEduTaxonomy(); });
    expect(fetchMock).toHaveBeenCalledTimes(10); // 5 initial + ONE refetch
    hooks.forEach((h) => expect(h.result.current.destinations).toEqual(["Canada", "Australia"]));
    NAMES["/api/v1/countries"] = ["Canada"];
  });

  it("a failed fetch is not kept: the fallback shows, and the next mount retries", async () => {
    respond = () => Promise.reject(new Error("offline"));
    const a = renderHook(() => useEduTaxonomy());
    await waitFor(() => expect(a.result.current.loading).toBe(false));
    expect(a.result.current.destinations.length).toBeGreaterThan(1); // hardcoded fallback still there
    respond = (url) => ok(NAMES[url]);
    const b = renderHook(() => useEduTaxonomy());
    await waitFor(() => expect(b.result.current.destinations).toEqual(["Canada"]));
  });

  it("a non-OK answer (e.g. 403) is not kept either", async () => {
    respond = () => Promise.resolve(new Response("{}", { status: 500 }));
    const a = renderHook(() => useEduTaxonomy());
    await waitFor(() => expect(a.result.current.loading).toBe(false));
    respond = (url) => ok(NAMES[url]);
    const b = renderHook(() => useEduTaxonomy());
    await waitFor(() => expect(b.result.current.destinations).toEqual(["Canada"]));
  });

  it("enabled:false fires no fetch and reports not loading", () => {
    const { result } = renderHook(() => useEduTaxonomy({ enabled: false }));
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current.loading).toBe(false);
  });
});
