// @vitest-environment jsdom

// EDGEX-183: the Application Stage bar is now a chevron bar with the reached dates inside it (EDGEX-211). Behaviour is unchanged.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import { StageStepperHorizontal } from "./stage-stepper-horizontal";
import type { ApplicationStage } from "@/types/database";

const mk = (n: number, extra: Partial<Record<number, Partial<ApplicationStage>>> = {}): ApplicationStage[] =>
  Array.from({ length: n }, (_, i) => ({ id: `s${i}`, name: `Stage ${i}`, slug: `stage-${i}`, color: "#123456", position: i, terminal_type: null, ...extra[i] }) as unknown as ApplicationStage);

let fetchMock: ReturnType<typeof vi.fn>;
let resolveFetch: (v: unknown) => void;
beforeEach(() => {
  toast.success.mockClear(); toast.error.mockClear();
  fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ data: { status: "from-server" } }) }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderBar(o: { stages?: ApplicationStage[]; current?: string; canManage?: boolean; stageDates?: Record<string, string> } = {}) {
  const onStageChange = vi.fn();
  render(
    <StageStepperHorizontal
      stages={o.stages ?? mk(5)} currentStageId={o.current ?? "s2"} applicationId="app-1" canManage={o.canManage ?? true}
      onStageChange={onStageChange} stageDates={o.stageDates}
    />,
  );
  return { onStageChange };
}
const bar = () => within(screen.getByRole("group", { name: "Application stage" })).getAllByRole("button");

describe("chevrons", () => {
  it.each([1, 2, 12, 20])("renders one chevron per stage (%i stages)", (n) => {
    renderBar({ stages: mk(n), current: "s0" });
    expect(bar()).toHaveLength(n);
  });

  it("current has aria-current=step and 'You are here'; past/upcoming are classified by position", () => {
    renderBar({ current: "s2" });
    const b = bar();
    expect(b[2]).toHaveAttribute("aria-current", "step");
    expect(b.filter((x) => x.hasAttribute("aria-current"))).toHaveLength(1);
    expect(b[2]).toHaveTextContent("You are here");
    expect(b[0].className).toContain("bg-[#dcdcdc]"); // done
    expect(b[1].className).toContain("bg-[#dcdcdc]");
    expect(b[2].className).toContain("bg-[#141414]"); // current
    expect(b[3].className).toContain("bg-[#efeff1]"); // upcoming
    expect(b[4].className).toContain("bg-[#efeff1]");
  });

  it("won / lost keep their labels and emphasis", () => {
    const stages = mk(4, { 2: { terminal_type: "won", name: "Enrolled stage" }, 3: { terminal_type: "lost", name: "Rejected" } });
    renderBar({ stages, current: "s0" });
    expect(bar()[2]).toHaveTextContent("Enrolled");
    expect(bar()[3]).toHaveTextContent("Ended");
    cleanup();
    renderBar({ stages, current: "s2" });
    expect(bar()[2].className).toContain("bg-[#1e7b34]");
    cleanup();
    renderBar({ stages, current: "s3" });
    expect(bar()[3].className).toContain("bg-[#b3261e]");
  });

  it("phone form: position line and non-current names are screen-reader-only", () => {
    renderBar({ stages: mk(12), current: "s3" });
    expect(screen.getByTestId("stage-position")).toHaveTextContent("Stage 3 · stage 4 of 12");
    expect(within(bar()[0]).getByText("Stage 0").className).toContain("max-[899px]:sr-only");
    expect(within(bar()[3]).getByText("Stage 3").className).not.toContain("sr-only");
  });
});

describe("clicking (behaviour unchanged)", () => {
  it("PATCHes {stage_id} once and calls onStageChange with the response status", async () => {
    const { onStageChange } = renderBar();
    expect(bar()[4]).toHaveAttribute("title", "Move to Stage 4");
    fireEvent.click(bar()[4]);
    await waitFor(() => expect(onStageChange).toHaveBeenCalledWith("s4", "from-server"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/v1/applications/app-1");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body as string)).toEqual({ stage_id: "s4" });
  });

  it("falls back to the stage slug when the response has no status; won/lost toast", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ data: {} }) });
    const stages = mk(4, { 3: { terminal_type: "won" }, 1: { terminal_type: "lost" } });
    const { onStageChange } = renderBar({ stages, current: "s2" });
    fireEvent.click(bar()[3]);
    await waitFor(() => expect(onStageChange).toHaveBeenCalledWith("s3", "stage-3"));
    expect(toast.success).toHaveBeenCalledWith("Application enrolled!");
    fireEvent.click(bar()[1]);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Application ended."));
  });

  it("no request when canManage is false or when clicking the current stage", () => {
    renderBar({ canManage: false });
    expect(bar()[4]).toBeDisabled();
    expect(bar()[4]).toHaveAttribute("title", "Stage 4");
    fireEvent.click(bar()[4]);
    cleanup();
    renderBar();
    expect(bar()[2]).toBeDisabled();
    fireEvent.click(bar()[2]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("while advancing everything is locked: a double click is one request", async () => {
    fetchMock.mockImplementation(() => new Promise((r) => { resolveFetch = r; }));
    const { onStageChange } = renderBar();
    fireEvent.click(bar()[4]);
    fireEvent.click(bar()[4]);
    fireEvent.click(bar()[3]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(bar()[3]).toBeDisabled();
    resolveFetch({ ok: true, json: async () => ({ data: { status: "ok" } }) });
    await waitFor(() => expect(onStageChange).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(bar()[3]).toBeEnabled());
  });

  it("a failure shows the error toast and does not call onStageChange", async () => {
    fetchMock.mockResolvedValue({ ok: false, json: async () => ({}) });
    const { onStageChange } = renderBar();
    fireEvent.click(bar()[4]);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't update stage. Please try again."));
    expect(onStageChange).not.toHaveBeenCalled();
    await waitFor(() => expect(bar()[4]).toBeEnabled());
  });
});

describe("dates inside the bar (EDGEX-211)", () => {
  it("each completed step shows the date it was reached under its name; no date = nothing; no second row of chips", () => {
    renderBar({ current: "s3", stageDates: { s1: "2026-07-03T12:00:00Z", s2: "2026-07-13T12:00:00Z", sX: "2026-01-01T12:00:00Z" } });
    expect(screen.queryByTestId("stage-trail")).toBeNull();
    const [s0, s1, s2, s3, s4] = bar();
    expect(within(s0).queryByTestId("stage-reached")).toBeNull(); // no date known: name only
    expect(within(s1).getByTestId("stage-reached")).toHaveTextContent(/^Jul 3(, 2026)?$/);
    expect(within(s1).getByTestId("stage-reached")).toHaveAttribute("title", "Reached Jul 3, 2026");
    expect(within(s2).getByTestId("stage-reached")).toHaveTextContent(/^Jul 13(, 2026)?$/);
    // the current and the coming steps never show a date; the current one keeps "You are here"
    expect(within(s3).queryByTestId("stage-reached")).toBeNull();
    expect(within(s3).getByText("You are here")).toBeInTheDocument();
    expect(within(s4).queryByTestId("stage-reached")).toBeNull();
  });
  it("a date for a stage that is not behind the current one is never shown", () => {
    renderBar({ current: "s1", stageDates: { s3: "2026-07-03T12:00:00Z" } });
    expect(screen.queryAllByTestId("stage-reached")).toHaveLength(0);
  });
  it("works without stageDates at all", () => {
    renderBar({ current: "s2" });
    expect(screen.queryAllByTestId("stage-reached")).toHaveLength(0);
  });
});

describe("fits any width (EDGEX-191)", () => {
  it("the bar never scrolls sideways and the chevrons share its width", () => {
    renderBar({ current: "s3" });
    const group = screen.getByRole("group", { name: "Application stage" });
    expect(group.className).not.toContain("overflow-x-auto");
    for (const b of within(group).getAllByRole("button")) {
      expect(b.className).toContain("min-w-0");
      expect(b.className).not.toMatch(/min-w-\[1\d\d px?\]|min-w-\[1[15]\dpx\]/);
    }
  });
  it("shows no 'Application Stage' heading text (the group keeps its aria-label)", () => {
    renderBar({ current: "s3" });
    expect(screen.queryByText("Application Stage")).toBeNull();
  });
});
