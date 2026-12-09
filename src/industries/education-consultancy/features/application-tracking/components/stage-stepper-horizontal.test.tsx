// @vitest-environment jsdom

// EDGEX-183: the Application Stage bar is a chevron bar with the reached dates inside it (EDGEX-211).
// EDGEX-216 item 4: clicks go to the page's one stage-move path; the bar adds a hint line and "Move here" on hover.

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

import { StageStepperHorizontal } from "./stage-stepper-horizontal";
import type { ApplicationStage } from "@/types/database";

const mk = (n: number, extra: Partial<Record<number, Partial<ApplicationStage>>> = {}): ApplicationStage[] =>
  Array.from({ length: n }, (_, i) => ({ id: `s${i}`, name: `Stage ${i}`, slug: `stage-${i}`, color: "#123456", position: i, terminal_type: null, ...extra[i] }) as unknown as ApplicationStage);

afterEach(() => { cleanup(); });

function renderBar(o: { stages?: ApplicationStage[]; current?: string; canManage?: boolean; stageDates?: Record<string, string>; movingTo?: string | null } = {}) {
  const onRequestMove = vi.fn();
  const utils = render(
    <StageStepperHorizontal
      stages={o.stages ?? mk(5)} currentStageId={o.current ?? "s2"} canManage={o.canManage ?? true}
      onRequestMove={onRequestMove} movingTo={o.movingTo} stageDates={o.stageDates}
    />,
  );
  return { onRequestMove, ...utils };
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

  it("won keeps its label and emphasis; lost stages are not on the bar (EDGEX-216 item 5)", () => {
    const stages = mk(5, { 2: { terminal_type: "won", name: "Enrolled stage" }, 3: { terminal_type: "lost", name: "Rejected" }, 4: { terminal_type: "lost", name: "Withdrawn" } });
    renderBar({ stages, current: "s0" });
    expect(bar()).toHaveLength(3); // the path ends at Enrolled
    expect(bar()[2]).toHaveTextContent("Enrolled");
    expect(screen.queryByText("Rejected")).toBeNull();
    expect(screen.queryByText("Withdrawn")).toBeNull();
    expect(screen.queryByTestId("stage-ended-pill")).toBeNull();
    cleanup();
    renderBar({ stages, current: "s2" });
    expect(bar()[2].className).toContain("bg-[#1e7b34]");
  });

  it("an ended application: red 'Ended: <stage>' pill after the bar; path reached up to the last dated stage", () => {
    const stages = mk(6, { 4: { terminal_type: "won", name: "Enrolled" }, 5: { terminal_type: "lost", name: "Rejected" } });
    const { onRequestMove } = renderBar({ stages, current: "s5", stageDates: { s0: "2026-01-02T00:00:00Z", s1: "2026-02-03T00:00:00Z" } });
    const b = bar();
    expect(b).toHaveLength(5);
    expect(b.filter((x) => x.hasAttribute("aria-current"))).toHaveLength(0);
    expect(screen.getByTestId("stage-ended-pill")).toHaveTextContent("Ended: Rejected");
    expect(b[0].className).toContain("bg-[#dcdcdc]");
    expect(b[1].className).toContain("bg-[#dcdcdc]");
    expect(b[2].className).toContain("bg-[#efeff1]");
    expect(screen.queryByTestId("stage-position")).toBeNull();
    // A path stage still reopens it through the page's move path (which asks first).
    fireEvent.click(b[1]);
    expect(onRequestMove).toHaveBeenCalledWith(stages[1]);
  });

  it("an ended application without reached dates: no path stage highlighted", () => {
    const stages = mk(4, { 3: { terminal_type: "lost", name: "Withdrawn" } });
    renderBar({ stages, current: "s3" });
    for (const b of bar()) expect(b.className).toContain("bg-[#efeff1]");
    expect(screen.getByTestId("stage-ended-pill")).toHaveTextContent("Ended: Withdrawn");
  });

  it("phone form: position line and non-current names are screen-reader-only", () => {
    renderBar({ stages: mk(12), current: "s3" });
    expect(screen.getByTestId("stage-position")).toHaveTextContent("Stage 3 · stage 4 of 12");
    expect(within(bar()[0]).getByText("Stage 0").className).toContain("max-[899px]:sr-only");
    expect(within(bar()[3]).getByText("Stage 3").className).not.toContain("sr-only");
  });
});

// EDGEX-216 item 4: the bar no longer sends its own request; it asks the page's one move path (useStageMove,
// tested in hooks/use-stage-move.test.tsx) and only shows that path's lock / spinner.
describe("clicking", () => {
  it("asks the page to move to the clicked stage (no request of its own)", () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { onRequestMove } = renderBar();
    expect(bar()[4]).toHaveAttribute("title", "Move to Stage 4");
    fireEvent.click(bar()[4]);
    expect(onRequestMove).toHaveBeenCalledTimes(1);
    expect(onRequestMove.mock.calls[0][0]).toMatchObject({ id: "s4" });
    expect(fetchMock).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("nothing happens without edit rights or on the current stage", () => {
    const a = renderBar({ canManage: false });
    expect(bar()[4]).toBeDisabled();
    expect(bar()[4]).toHaveAttribute("title", "Stage 4");
    fireEvent.click(bar()[4]);
    expect(a.onRequestMove).not.toHaveBeenCalled();
    cleanup();
    const b = renderBar();
    expect(bar()[2]).toBeDisabled();
    fireEvent.click(bar()[2]);
    expect(b.onRequestMove).not.toHaveBeenCalled();
  });

  it("while a move is running everything is locked and the target shows a spinner", () => {
    const { onRequestMove } = renderBar({ movingTo: "s4" });
    for (const b of bar()) expect(b).toBeDisabled();
    fireEvent.click(bar()[3]);
    expect(onRequestMove).not.toHaveBeenCalled();
    expect(bar()[4].querySelector(".animate-spin")).not.toBeNull();
  });

  it("hint line and 'Move here' only when the user can move stages; never 'Move here' on the current one", () => {
    const { unmount } = renderBar();
    expect(screen.getByTestId("stage-bar-hint")).toHaveTextContent("Click any stage to move this application there");
    expect(within(bar()[4]).getByTestId("stage-move-here")).toHaveTextContent("Move here");
    expect(within(bar()[2]).queryByTestId("stage-move-here")).toBeNull();
    unmount();
    renderBar({ canManage: false });
    expect(screen.queryByTestId("stage-bar-hint")).toBeNull();
    expect(screen.queryAllByTestId("stage-move-here")).toHaveLength(0);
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
