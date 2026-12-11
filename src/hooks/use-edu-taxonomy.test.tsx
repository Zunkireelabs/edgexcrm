// @vitest-environment jsdom
// EDGEX-256: the 5 lists are fetched once per tab and shared by every mounted instance.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";

// The browser auth client: tests drive sign-in/out by calling the captured listener.
let authListener: ((event: string, session: { user: { id: string } } | null) => void) | null = null;
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { onAuthStateChange: (cb: typeof authListener) => { authListener = cb; return { data: { subscription: { unsubscribe() {} } } }; } },
  }),
}));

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
  authListener = null;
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

  describe("auth changes drop the shared lists (tenant data must not outlive the session)", () => {
    const signIn = (id: string) => act(() => authListener?.("SIGNED_IN", { user: { id } }));

    it("after SIGNED_OUT the next mount refetches and never shows the previous user's lists", async () => {
      NAMES["/api/v1/countries"] = ["Atlantis"]; // tenant X's list (not in the hardcoded fallback)
      const a = renderHook(() => useEduTaxonomy());
      await waitFor(() => expect(authListener).not.toBeNull());
      signIn("userA");
      await waitFor(() => expect(a.result.current.loading).toBe(false));
      expect(a.result.current.destinations).toEqual(["Atlantis"]);
      a.unmount();
      act(() => authListener?.("SIGNED_OUT", null));
      NAMES["/api/v1/countries"] = ["Japan"]; // tenant Y's list
      const b = renderHook(() => useEduTaxonomy());
      expect(b.result.current.destinations).not.toContain("Atlantis"); // nothing of A's before B's own fetch lands
      await waitFor(() => expect(b.result.current.destinations).toEqual(["Japan"]));
      expect(fetchMock).toHaveBeenCalledTimes(10); // 5 for A + 5 more for B
      NAMES["/api/v1/countries"] = ["Canada"];
    });

    it("a different user id (sign-in as someone else) also drops them; the same user's token refresh does not", async () => {
      const a = renderHook(() => useEduTaxonomy());
      await waitFor(() => expect(authListener).not.toBeNull());
      signIn("userA");
      await waitFor(() => expect(a.result.current.loading).toBe(false));
      act(() => authListener?.("TOKEN_REFRESHED", { user: { id: "userA" } }));
      renderHook(() => useEduTaxonomy());
      expect(fetchMock).toHaveBeenCalledTimes(5); // still cached
      signIn("userB");
      renderHook(() => useEduTaxonomy());
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(10));
    });

    it("an in-flight fetch that lands after a sign-out is not kept", async () => {
      let release!: () => void;
      const gate = new Promise<void>((res) => { release = res; });
      respond = (url) => gate.then(() => ok(NAMES[url]));
      renderHook(() => useEduTaxonomy());
      await waitFor(() => expect(authListener).not.toBeNull());
      signIn("userA");
      act(() => authListener?.("SIGNED_OUT", null));
      await act(async () => { release(); await gate; });
      respond = (url) => ok(NAMES[url]);
      renderHook(() => useEduTaxonomy());
      await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(10));
    });
  });
});
