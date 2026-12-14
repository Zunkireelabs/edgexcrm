// @vitest-environment jsdom

// EDGEX-225: the student page status selector (Version 2): a full-width selector at the top of the stage card in the
// status's own soft colours, no "Stage" label, "Next: X", and a green "N of N done".

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

import { StageCard, progressAllDone, type StageCardProps } from "./stage-card";
import { statusTint } from "./lib/status-tint";
import type { StageCardModel } from "./lib/stage-card-model";
import type { PipelineStage } from "@/types/database";

// Radix Popover / cmdk need these in jsdom.
vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
Element.prototype.scrollIntoView = () => {};

afterEach(() => { cleanup(); });

const model = (over: Partial<StageCardModel> = {}): StageCardModel => ({
  hidden: false,
  segments: [
    { id: "l1", name: "Pre-qualified", color: "#111", state: "done" },
    { id: "l2", name: "Qualified", color: "#222", state: "done" },
    { id: "l3", name: "Prospects", color: "#ea7a2b", state: "current" },
    { id: "l4", name: "Applications", color: "#333", state: "later" },
  ],
  current: { id: "l3", name: "Prospects", color: "#ea7a2b" },
  next: { id: "l4", name: "Applications", slug: "applications" },
  nextTitle: "Applications",
  progress: "1 of 3 done",
  hint: null,
  requirements: [],
  main: { kind: "none", label: "", enabled: false, disabledReason: null },
  footer: { revert: { show: false, label: "", enabled: false, tooltip: null }, moveTo: false, archive: false },
  ...over,
} as StageCardModel);

const st = (id: string, name: string, color: string, position: number) =>
  ({ id, name, color, position, slug: id, pipeline_id: "p1" }) as unknown as PipelineStage;
const STATUSES = [st("s2", "Application Ready", "#ea7a2b", 2), st("s1", "Need to Contact", "#ef4444", 1)];

function renderCard(over: Partial<StageCardProps> = {}) {
  const onStatus = vi.fn();
  const props: StageCardProps = {
    model: model(), statuses: STATUSES, statusId: "s2", canChangeStatus: true, onStatus,
    onMain: vi.fn(), onRequirement: vi.fn(), onRevert: vi.fn(), moveOptions: [], currentListId: "l3", onMovePick: vi.fn(),
    onArchive: vi.fn(), archived: null, onRestore: vi.fn(), ...over,
  };
  render(<StageCard {...props} />);
  return { onStatus };
}

describe("StageCard status selector (EDGEX-225)", () => {
  it("no 'Stage' label and no '<Stage> ·' prefix; the selector shows the full status name in its colours", () => {
    renderCard();
    const card = screen.getByRole("region", { name: "Stage" });
    expect(within(card).queryByText("Stage")).toBeNull();
    expect(within(card).queryByText(/Prospects ·/)).toBeNull();
    const sel = screen.getByRole("button", { name: "Change status" });
    expect(sel).toHaveAttribute("aria-haspopup", "listbox");
    expect(sel).toHaveAttribute("aria-expanded", "false");
    expect(within(sel).getByTestId("status-name")).toHaveTextContent("Application Ready");
    expect(within(sel).getByTestId("status-name").className).not.toContain("max-w-[170px]");
    const t = statusTint("#ea7a2b");
    expect(sel.style.color).toBe(hexToRgb(t.text));
    expect(sel.style.borderColor).toBe(hexToRgb(t.border));
    const top = screen.getByTestId("stage-card-top");
    expect(top.style.background).toBe(hexToRgb(t.bg));
  });

  it("no status: dashed amber '+ Set a status' on a soft amber card top", () => {
    renderCard({ statusId: null });
    const sel = screen.getByRole("button", { name: "Change status" });
    expect(sel).toHaveTextContent("+ Set a status");
    expect(sel.style.borderStyle).toBe("dashed");
    expect(screen.getByTestId("stage-card-top").style.background).toBe(hexToRgb("#fffbeb"));
  });

  it("read-only: same look without a button; no status shows nothing", () => {
    renderCard({ canChangeStatus: false });
    expect(screen.queryByRole("button", { name: "Change status" })).toBeNull();
    expect(screen.getByTestId("status-selector")).toHaveTextContent("Application Ready");
    expect(screen.getByTestId("status-selector").querySelector("svg")).toBeNull(); // no ⌄
    cleanup();
    renderCard({ canChangeStatus: false, statusId: null });
    expect(screen.queryByTestId("status-selector")).toBeNull();
    expect(screen.queryByText("+ Set a status")).toBeNull();
  });

  it("archived: no selector, the archived chip on a neutral top", () => {
    renderCard({ archived: { reason: "Not interested", text: "Archived 2 days ago", restoreLabel: "Restore" } });
    expect(screen.queryByRole("button", { name: "Change status" })).toBeNull();
    expect(screen.getByText("Archived · Not interested")).toBeInTheDocument();
    expect(screen.getByTestId("stage-card-top").style.background).toBe(hexToRgb("#f6f7f9"));
  });

  it("dropdown: 'Status in <stage>' header, colour dots, the current one ticked; picking saves", () => {
    const { onStatus } = renderCard();
    fireEvent.click(screen.getByRole("button", { name: "Change status" }));
    expect(screen.getByTestId("picker-header")).toHaveTextContent("Status in Prospects");
    const options = screen.getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["Need to Contact", "Application Ready"]); // by position
    expect(options[1].className).toContain("bg-[#f6f7f9]");
    expect(options[1].querySelector("svg")).not.toBeNull(); // the tick
    expect(options[0].querySelector("svg")).toBeNull();
    expect(options[0].className).not.toContain("bg-[#f6f7f9]");
    expect(options[0].querySelector("span[aria-hidden]")).not.toBeNull(); // colour dot
    expect((options[0].querySelector("span[aria-hidden]") as HTMLElement).style.background).toBe(hexToRgb("#ef4444"));
    fireEvent.click(options[0]);
    expect(onStatus).toHaveBeenCalledWith(STATUSES[1]);
  });

  it("stage bar is 6px; the current stage name is bold", () => {
    renderCard();
    const top = screen.getByTestId("stage-card-top");
    expect(top.querySelectorAll("i.h-1\\.5")).toHaveLength(4);
    const current = within(top).getByText("Prospects");
    expect(current).toHaveAttribute("aria-current", "step");
    expect(current.className).toContain("font-semibold");
  });

  it("'Next: X'; progress is green only when everything is done", () => {
    renderCard();
    expect(screen.getByText(/^Next:/)).toHaveTextContent("Next: Applications");
    expect(screen.getByTestId("stage-progress").className).not.toContain("text-[#12805c]");
    cleanup();
    renderCard({ model: model({ progress: "3 of 3 done" }) });
    expect(screen.getByTestId("stage-progress").className).toContain("text-[#12805c]");
  });

  it("hidden model renders nothing", () => {
    renderCard({ model: model({ hidden: true }) });
    expect(screen.queryByRole("region", { name: "Stage" })).toBeNull();
  });
});

describe("progressAllDone", () => {
  it.each([["3 of 3 done", true], ["1 of 1 done", true], ["2 of 3 done", false], ["0 of 0 done", false], [null, false]] as const)("%s -> %s", (p, want) => {
    expect(progressAllDone(p)).toBe(want);
  });
});

function hexToRgb(hex: string): string {
  const h = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  return `rgb(${r}, ${g}, ${b})`;
}
