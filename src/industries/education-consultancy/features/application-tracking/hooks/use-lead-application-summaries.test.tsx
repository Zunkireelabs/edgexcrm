// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor, cleanup } from "@testing-library/react";
import { useLeadApplicationSummaries } from "./use-lead-application-summaries";

const A = "00000000-0000-4000-8000-000000000001";
const B = "00000000-0000-4000-8000-000000000002";
const summary = { id: "app-1", university_name: "Monash", program_name: "MBA", intake_term: null, intake_start_date: null, stage: null };

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn(async () => new Response(JSON.stringify({ data: { [A]: [summary] } }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => cleanup());

describe("useLeadApplicationSummaries", () => {
  it("makes no request at all when disabled (non-education, or the column is hidden)", async () => {
    const { result } = renderHook(() => useLeadApplicationSummaries([A, B], false));
    await Promise.resolve();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(result.current).toEqual({ data: null, error: false });
  });
  it("makes no request for an empty page", async () => {
    renderHook(() => useLeadApplicationSummaries([], true));
    await Promise.resolve();
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("loads once for the visible ids (sorted, de-duplicated) and exposes a Map; absent leads are simply missing", async () => {
    const { result } = renderHook(() => useLeadApplicationSummaries([B, A, A], true));
    expect(result.current.data).toBeNull(); // loading
    await waitFor(() => expect(result.current.data).not.toBeNull());
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(`/api/v1/applications/by-leads?lead_ids=${encodeURIComponent(`${A},${B}`)}`);
    expect(result.current.data!.get(A)).toEqual([summary]);
    expect(result.current.data!.get(B)).toBeUndefined();
    expect(result.current.error).toBe(false);
  });
  it("the same ids in another order do not refetch; a different set does, and shows loading until it lands", async () => {
    const { result, rerender } = renderHook(({ ids }) => useLeadApplicationSummaries(ids, true), { initialProps: { ids: [A, B] } });
    await waitFor(() => expect(result.current.data).not.toBeNull());
    rerender({ ids: [B, A] });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    rerender({ ids: [A] });
    expect(result.current.data).toBeNull();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(result.current.data).not.toBeNull());
  });
  it("a failed request is an error (the cell shows a dash), not an empty answer", async () => {
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 500 }));
    const { result } = renderHook(() => useLeadApplicationSummaries([A], true));
    await waitFor(() => expect(result.current.error).toBe(true));
    expect(result.current.data).toBeNull();
  });
  it("aborts the in-flight request when the rows change", async () => {
    const signals: AbortSignal[] = [];
    fetchMock.mockImplementation((_u: string, init: RequestInit) => {
      signals.push(init.signal as AbortSignal);
      return new Promise(() => {});
    });
    const { rerender } = renderHook(({ ids }) => useLeadApplicationSummaries(ids, true), { initialProps: { ids: [A] } });
    rerender({ ids: [B] });
    expect(signals[0].aborted).toBe(true);
  });
});
