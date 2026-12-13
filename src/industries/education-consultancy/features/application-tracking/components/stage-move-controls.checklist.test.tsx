// @vitest-environment jsdom
// EDGEX-270: the Stage card's "still needed" checklist, the grey Move button, and "N missing" in Move to….
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import type { ApplicationStage } from "@/types/database";
import type { StageMove } from "../hooks/use-stage-move";
import { StageMoveBlock } from "./stage-move-controls";

class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
Element.prototype.scrollIntoView = () => {};
afterEach(cleanup);

const st = (id: string, name: string, position: number, terminal_type: "won" | "lost" | null = null) =>
  ({ id, name, slug: id, color: "#000", position, terminal_type }) as unknown as ApplicationStage;
const STAGES = [st("short", "Shortlisted", 1), st("docs", "Documents Pending", 2), st("applied", "Applied", 3), st("cond", "Conditional Offer", 4), st("rej", "Rejected", 9, "lost")];
const move = (request = vi.fn()): StageMove => ({ movingTo: null, pending: null, request, confirm: vi.fn(), cancel: vi.fn() });

function card(values: Record<string, unknown>, extra: { isOwner?: boolean; onAdd?: (f: string) => void; request?: ReturnType<typeof vi.fn> } = {}) {
  render(<StageMoveBlock stages={STAGES} currentStageId="docs" move={move(extra.request)} values={values} isOwner={extra.isOwner} onAdd={extra.onAdd} />);
}

describe("Stage card checklist (EDGEX-270)", () => {
  it("shows 'N of M', the item to do with an Add link, and a grey Move button that does nothing", () => {
    const request = vi.fn(); const onAdd = vi.fn();
    card({}, { request, onAdd });
    expect(screen.getByTestId("stage-progress")).toHaveTextContent("0 of 1");
    const list = screen.getByTestId("stage-checklist");
    expect(within(list).getByText("Application fee paid")).toBeInTheDocument();
    fireEvent.click(within(list).getByRole("button", { name: "Add" }));
    expect(onAdd).toHaveBeenCalledWith("application_fee_paid");
    const next = screen.getByTestId("stage-move-next");
    expect(next).toBeDisabled();
    expect(next).toHaveAttribute("title", "Still needed: Application fee paid");
    fireEvent.click(next);
    expect(request).not.toHaveBeenCalled();
  });

  it("everything done: green '1 of 1', a tick, no Add link, and Move works", () => {
    const request = vi.fn();
    card({ application_fee_paid: true }, { request });
    expect(screen.getByTestId("stage-progress")).toHaveTextContent("1 of 1");
    expect(screen.getByTestId("stage-progress").className).toContain("text-[#12805c]");
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
    fireEvent.click(screen.getByTestId("stage-move-next"));
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("an owner can still press Move with items missing (EDGEX-183)", () => {
    const request = vi.fn();
    card({}, { isOwner: true, request });
    expect(screen.getByTestId("stage-move-next")).toBeEnabled();
    fireEvent.click(screen.getByTestId("stage-move-next"));
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("no values given (old callers): no checklist and Move is never grey", () => {
    render(<StageMoveBlock stages={STAGES} currentStageId="docs" move={move()} />);
    expect(screen.queryByTestId("stage-checklist")).toBeNull();
    expect(screen.getByTestId("stage-move-next")).toBeEnabled();
  });

  it("Move to… greys forward stages that aren't ready with 'N missing'; back and ended stay pickable", async () => {
    card({});
    fireEvent.click(screen.getByTestId("stage-move-menu"));
    await screen.findAllByRole("option");
    const opt = (n: RegExp) => screen.getByRole("option", { name: n });
    expect(opt(/Applied/)).toHaveTextContent("1 missing");
    expect(opt(/Applied/)).toHaveAttribute("aria-disabled", "true");
    expect(opt(/Conditional Offer/)).toHaveTextContent("2 missing");
    expect(opt(/Shortlisted/)).not.toHaveTextContent("missing");
    expect(opt(/Shortlisted/)).not.toHaveAttribute("aria-disabled", "true");
    expect(opt(/Rejected/)).not.toHaveAttribute("aria-disabled", "true");
  });
});
