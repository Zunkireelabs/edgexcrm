// @vitest-environment jsdom
// EDGEX-258: tenant reference data (agents, colleges, countries, intakes, programs) must not outlive the signed-in user.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor, act } from "@testing-library/react";

vi.mock("sonner", () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
let authListener: ((event: string, session: { user: { id: string } } | null) => void) | null = null;
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { onAuthStateChange: (cb: typeof authListener) => { authListener = cb; return { data: { subscription: { unsubscribe() {} } } }; } },
  }),
}));

import { useApplicationReferenceData, __resetApplicationReferenceDataForTests } from "./use-application-reference-data";

let agentName = "Agent of tenant X";
let programName = "Program of tenant X";
let gate: Promise<void> | null = null;
let fetchMock: ReturnType<typeof vi.fn>;
const json = (data: unknown) => new Response(JSON.stringify({ data }));
const answer = async (url: string) => {
  if (gate) await gate;
  if (url.startsWith("/api/v1/agents")) return json([{ id: "a1", name: agentName, agent_type: "agent" }]);
  if (url.startsWith("/api/v1/partner-colleges")) return json([{ id: "c1", name: "College", country: "UK" }]);
  if (url.startsWith("/api/v1/countries")) return json([{ name: "Canada" }]);
  if (url.startsWith("/api/v1/intake-months")) return json([{ name: "September" }]);
  if (url.startsWith("/api/v1/intake-years")) return json([{ name: "2027" }]);
  if (url.startsWith("/api/v1/study-programs")) return json([{ id: "p1", name: programName }]);
  return json([]);
};
const signIn = (id: string) => act(() => authListener?.("SIGNED_IN", { user: { id } }));
const refCalls = () => fetchMock.mock.calls.filter(([u]) => String(u).startsWith("/api/v1/agents")).length;
const programCalls = () => fetchMock.mock.calls.filter(([u]) => String(u).startsWith("/api/v1/study-programs")).length;

beforeEach(() => {
  authListener = null;
  gate = null;
  agentName = "Agent of tenant X";
  programName = "Program of tenant X";
  __resetApplicationReferenceDataForTests();
  fetchMock = vi.fn((url: string) => answer(url));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("useApplicationReferenceData: no cache across users (EDGEX-258)", () => {
  it("after SIGNED_OUT the next mount refetches and never shows the previous user's data", async () => {
    const a = renderHook(() => useApplicationReferenceData());
    await waitFor(() => expect(authListener).not.toBeNull());
    signIn("userA");
    await waitFor(() => expect(a.result.current.agents[0]?.name).toBe("Agent of tenant X"));
    a.unmount();
    renderHook(() => useApplicationReferenceData()).unmount();
    expect(refCalls()).toBe(1); // cached while the same user is signed in

    act(() => authListener?.("SIGNED_OUT", null));
    agentName = "Agent of tenant Y";
    const b = renderHook(() => useApplicationReferenceData());
    expect(b.result.current.agents).toEqual([]); // nothing of X's before Y's own fetch lands
    await waitFor(() => expect(b.result.current.agents[0]?.name).toBe("Agent of tenant Y"));
    expect(refCalls()).toBe(2);
  });

  it("a cached programs list is dropped on a user change: the next load refetches", async () => {
    const a = renderHook(() => useApplicationReferenceData());
    await waitFor(() => expect(authListener).not.toBeNull());
    signIn("userA");
    await act(async () => { await a.result.current.fetchPrograms("u1"); });
    await act(async () => { await a.result.current.fetchPrograms("u1"); });
    expect(programCalls()).toBe(1);

    signIn("userB");
    programName = "Program of tenant Y";
    let got: { name: string }[] = [];
    await act(async () => { got = await a.result.current.fetchPrograms("u1"); });
    expect(programCalls()).toBe(2);
    expect(got[0].name).toBe("Program of tenant Y");
  });

  it("a same-user TOKEN_REFRESHED does not drop anything", async () => {
    const a = renderHook(() => useApplicationReferenceData());
    await waitFor(() => expect(authListener).not.toBeNull());
    signIn("userA");
    await waitFor(() => expect(a.result.current.agents.length).toBe(1));
    await act(async () => { await a.result.current.fetchPrograms("u1"); });
    act(() => authListener?.("TOKEN_REFRESHED", { user: { id: "userA" } }));
    renderHook(() => useApplicationReferenceData());
    await act(async () => { await a.result.current.fetchPrograms("u1"); });
    expect(refCalls()).toBe(1);
    expect(programCalls()).toBe(1);
  });

  it("a fetch in flight at sign-out is not kept", async () => {
    let release!: () => void;
    gate = new Promise<void>((res) => { release = res; });
    renderHook(() => useApplicationReferenceData());
    await waitFor(() => expect(authListener).not.toBeNull());
    signIn("userA");
    act(() => authListener?.("SIGNED_OUT", null));
    await act(async () => { release(); await gate; });
    gate = null;
    const b = renderHook(() => useApplicationReferenceData());
    await waitFor(() => expect(b.result.current.agents.length).toBe(1));
    expect(refCalls()).toBe(2); // the late result of the first fetch did not land in the cache
  });
});
