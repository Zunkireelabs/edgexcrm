// @vitest-environment jsdom
// EDGEX-256: the shell and the Leads table both mount this hook; simultaneous mounts and polls share one request.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { useBadgeCounts } from "./use-badge-counts";

const payload = { data: { unread_notifications: 3, unread_leads: 2, unread_lead_ids: ["a"], outreach_due: 1 } };
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  fetchMock = vi.fn(() => Promise.resolve(new Response(JSON.stringify(payload))));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("useBadgeCounts", () => {
  it("2 hooks mounted together = 1 request, and both get the counts", async () => {
    const a = renderHook(() => useBadgeCounts());
    const b = renderHook(() => useBadgeCounts());
    await waitFor(() => expect(a.result.current.counts.unread_leads).toBe(2));
    await waitFor(() => expect(b.result.current.counts.unread_leads).toBe(2));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("a later request after the first one settled goes out again", async () => {
    const a = renderHook(() => useBadgeCounts());
    await waitFor(() => expect(a.result.current.counts.unread_leads).toBe(2));
    await a.result.current.refresh();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
