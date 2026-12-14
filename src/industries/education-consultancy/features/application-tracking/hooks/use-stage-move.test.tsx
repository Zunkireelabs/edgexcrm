// @vitest-environment jsdom
// EDGEX-216 item 4: the Application page's ONE stage-move path, through the real controls (button, ⌄ menu, confirm).
// fetch is mocked: no network, no database.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, act, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { useState } from "react";

class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;
Element.prototype.scrollIntoView = () => {};

type ToastOpts = { action?: { label: string; onClick: () => void }; duration?: number };
const toast = vi.hoisted(() => ({ success: vi.fn<(...args: unknown[]) => string>(() => "toast-1"), error: vi.fn(), dismiss: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import { useStageMove, UNDO_MS } from "./use-stage-move";
import { StageMoveBlock, StageMoveConfirm } from "../components/stage-move-controls";
import type { ApplicationStage } from "@/types/database";

const st = (id: string, name: string, position: number, terminal_type: "won" | "lost" | null = null) =>
  ({ id, name, slug: id, color: "#000", position, terminal_type }) as unknown as ApplicationStage;
const STAGES = [st("s0", "Need to Start", 0), st("s1", "Shortlisted", 1), st("s2", "Applied", 2), st("won", "Enrolled", 3, "won"), st("rej", "Rejected", 4, "lost")];

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  toast.success.mockClear(); toast.error.mockClear(); toast.dismiss.mockClear();
  fetchMock = vi.fn(async (_u: string, init?: RequestInit) => ({ ok: true, json: async () => ({ data: { status: JSON.parse(String(init?.body)).stage_id } }) }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function Harness({ start = "s0", canManage = true, onChange = vi.fn(), appId = "app-1", offer, applied }: { applied?: string | null; start?: string; canManage?: boolean; offer?: "conditional" | "unconditional" | null; onChange?: (id: string, status: string, offer?: unknown) => void; appId?: string }) {
  const [stageId, setStageId] = useState(start);
  const move = useStageMove({
    applicationId: appId, stages: STAGES, currentStageId: stageId, canManage, offerType: offer, appliedDate: applied,
    onStageChange: (id, status, offer) => { setStageId(id); if (offer === undefined) onChange(id, status); else onChange(id, status, offer); },
  });
  return (
    <>
      <span data-testid="current">{stageId}</span>
      <StageMoveBlock stages={STAGES} currentStageId={stageId} move={move} />
      <StageMoveConfirm stages={STAGES} currentStageId={stageId} move={move} />
    </>
  );
}
const patches = () => fetchMock.mock.calls.map(([u, i]) => [u, (i as RequestInit).method, JSON.parse(String((i as RequestInit).body))]);
// EDGEX-269: "Move to…" is the lead page's searchable Picker (options, not menu items).
const openMenu = async () => {
  fireEvent.click(screen.getByTestId("stage-move-menu"));
  await screen.findAllByRole("option");
};
const option = (name: RegExp) => screen.getByRole("option", { name });
const lastToast = () => toast.success.mock.calls.at(-1) as [string, ToastOpts];

describe("next-stage button", () => {
  it("moves one step with no check: one PATCH, then 'Moved to X' with Undo for about 8 s", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    expect(screen.getByTestId("stage-move-next")).toHaveTextContent("Move to Shortlisted");
    fireEvent.click(screen.getByTestId("stage-move-next"));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith("s1", "s1"));
    expect(screen.queryByTestId("stage-move-confirm")).toBeNull();
    expect(patches()).toEqual([["/api/v1/applications/app-1", "PATCH", { stage_id: "s1" }]]);
    const [msg, opts] = lastToast();
    expect(msg).toBe("Moved to Shortlisted");
    expect(opts.action?.label).toBe("Undo");
    expect(opts.duration).toBe(UNDO_MS);
  });

  it("EDGEX-230: carries the offer_type the server set with the move (and Undo carries the one it set back)", async () => {
    fetchMock.mockImplementation(async (_u: string, init?: RequestInit) => {
      const stage = JSON.parse(String(init?.body)).stage_id;
      return { ok: true, json: async () => ({ data: { status: stage, offer_type: stage === "s1" ? "conditional" : null } }) };
    });
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.click(screen.getByTestId("stage-move-next"));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith("s1", "s1", "conditional"));
    await act(async () => { lastToast()[1].action!.onClick(); });
    await waitFor(() => expect(onChange).toHaveBeenLastCalledWith("s0", "s0", null));
  });

  describe("EDGEX-230: Undo restores the offer type the move changed", () => {
    const answer = (offer: unknown) => fetchMock.mockImplementation(async (_u: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      return { ok: true, json: async () => ({ data: { status: body.stage_id, ...("offer_type" in body ? { offer_type: body.offer_type } : offer === "omit" ? {} : { offer_type: offer }) } }) };
    });
    const undoClick = async () => { await act(async () => { lastToast()[1].action!.onClick(); }); };

    it("the move cleared 'conditional': Undo sends stage + the old offer_type in the SAME PATCH", async () => {
      answer(null);
      render(<Harness offer="conditional" />);
      fireEvent.click(screen.getByTestId("stage-move-next"));
      await waitFor(() => expect(patches()).toHaveLength(1));
      expect(patches()[0][2]).toEqual({ stage_id: "s1" }); // the move itself sends no offer_type (the server decides)
      await undoClick();
      await waitFor(() => expect(patches()).toHaveLength(2));
      expect(patches()[1][2]).toEqual({ stage_id: "s0", offer_type: "conditional" });
    });

    it("the move did not change the offer type: Undo sends only the stage", async () => {
      answer("conditional");
      render(<Harness offer="conditional" />);
      fireEvent.click(screen.getByTestId("stage-move-next"));
      await waitFor(() => expect(patches()).toHaveLength(1));
      await undoClick();
      await waitFor(() => expect(patches()).toHaveLength(2));
      expect(patches()[1][2]).toEqual({ stage_id: "s0" });
    });

    it("the answer carries no offer_type (old server): Undo sends only the stage", async () => {
      answer("omit");
      render(<Harness offer="conditional" />);
      fireEvent.click(screen.getByTestId("stage-move-next"));
      await waitFor(() => expect(patches()).toHaveLength(1));
      await undoClick();
      await waitFor(() => expect(patches()).toHaveLength(2));
      expect(patches()[1][2]).toEqual({ stage_id: "s0" });
    });

    it("the move SET an offer (none before): Undo sends offer_type null to put it back to none", async () => {
      answer("conditional");
      render(<Harness offer={null} />);
      fireEvent.click(screen.getByTestId("stage-move-next"));
      await waitFor(() => expect(patches()).toHaveLength(1));
      await undoClick();
      await waitFor(() => expect(patches()).toHaveLength(2));
      expect(patches()[1][2]).toEqual({ stage_id: "s0", offer_type: null });
    });
  });

  describe("EDGEX-233: Undo clears an Applied date the move filled in", () => {
    const answer = (data: Record<string, unknown>) => fetchMock.mockImplementation(async (_u: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      return { ok: true, json: async () => ({ data: { status: body.stage_id, ...data, ...("applied_date" in body ? { applied_date: body.applied_date } : {}) } }) };
    });
    const undoClick = async () => { await act(async () => { lastToast()[1].action!.onClick(); }); };

    it("the move set the date (none before): Undo sends applied_date null with the stage", async () => {
      answer({ applied_date: "2026-12-09" });
      render(<Harness applied={null} />);
      fireEvent.click(screen.getByTestId("stage-move-next"));
      await waitFor(() => expect(patches()).toHaveLength(1));
      expect(patches()[0][2]).toEqual({ stage_id: "s1" });
      await undoClick();
      await waitFor(() => expect(patches()).toHaveLength(2));
      expect(patches()[1][2]).toEqual({ stage_id: "s0", applied_date: null });
    });
    it("a date that was already there is never cleared by Undo", async () => {
      answer({ applied_date: "2026-01-02" });
      render(<Harness applied="2026-01-02" />);
      fireEvent.click(screen.getByTestId("stage-move-next"));
      await waitFor(() => expect(patches()).toHaveLength(1));
      await undoClick();
      await waitFor(() => expect(patches()).toHaveLength(2));
      expect(patches()[1][2]).toEqual({ stage_id: "s0" });
    });
    it("the move did not set a date (answer still null): Undo sends only the stage", async () => {
      answer({ applied_date: null });
      render(<Harness applied={null} />);
      fireEvent.click(screen.getByTestId("stage-move-next"));
      await waitFor(() => expect(patches()).toHaveLength(1));
      await undoClick();
      await waitFor(() => expect(patches()).toHaveLength(2));
      expect(patches()[1][2]).toEqual({ stage_id: "s0" });
    });
  });

  it("a double click is one request", async () => {
    let resolve!: (v: unknown) => void;
    fetchMock.mockImplementationOnce(() => new Promise((r) => { resolve = r; }));
    render(<Harness />);
    fireEvent.click(screen.getByTestId("stage-move-next"));
    fireEvent.click(screen.getByTestId("stage-move-next"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => { resolve({ ok: true, json: async () => ({ data: { status: "s1" } }) }); });
    await waitFor(() => expect(screen.getByTestId("current")).toHaveTextContent("s1"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("EDGEX-270: a move the server refuses (422) shows the server's reason, changes nothing and unlocks the card", async () => {
    fetchMock.mockImplementation(async () => ({ ok: false, status: 422, json: async () => ({ error: { code: "STAGE_REQUIREMENTS", message: "Still needed before Shortlisted: Intake" } }) }));
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    fireEvent.click(screen.getByTestId("stage-move-next"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Still needed before Shortlisted: Intake"));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByTestId("current")).toHaveTextContent("s0");
    expect(screen.getByTestId("stage-move-next")).toBeEnabled(); // no stuck "moving…"
  });

  it("a failed move: error toast, stage unchanged", async () => {
    fetchMock.mockResolvedValueOnce({ ok: false, json: async () => ({}) });
    render(<Harness />);
    fireEvent.click(screen.getByTestId("stage-move-next"));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't update stage. Please try again."));
    expect(screen.getByTestId("current")).toHaveTextContent("s0");
  });
});

describe("Undo", () => {
  it("PATCHes back to the previous stage", async () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId("stage-move-next"));
    await waitFor(() => expect(screen.getByTestId("current")).toHaveTextContent("s1"));
    await act(async () => { lastToast()[1].action!.onClick(); });
    await waitFor(() => expect(screen.getByTestId("current")).toHaveTextContent("s0"));
    expect(patches().map((p) => p[2])).toEqual([{ stage_id: "s1" }, { stage_id: "s0" }]);
    expect(toast.success).toHaveBeenLastCalledWith("Moved back to Need to Start");
  });

  it("a failed undo says how to fix it", async () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId("stage-move-next"));
    await waitFor(() => expect(screen.getByTestId("current")).toHaveTextContent("s1"));
    fetchMock.mockResolvedValueOnce({ ok: false, json: async () => ({}) });
    await act(async () => { lastToast()[1].action!.onClick(); });
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith("Couldn't undo. Move it back from the stage bar."));
    expect(screen.getByTestId("current")).toHaveTextContent("s1");
  });
});

describe("leaving the application", () => {
  it("another application: the Undo toast closes and a late Undo sends nothing", async () => {
    const onChange = vi.fn();
    const { rerender } = render(<Harness onChange={onChange} />);
    fireEvent.click(screen.getByTestId("stage-move-next"));
    await waitFor(() => expect(onChange).toHaveBeenCalledTimes(1));
    const undo = lastToast()[1].action!.onClick;
    rerender(<Harness onChange={onChange} appId="app-2" />);
    expect(toast.dismiss).toHaveBeenCalledWith("toast-1");
    await act(async () => { undo(); });
    expect(fetchMock).toHaveBeenCalledTimes(1); // only the original move
    expect(onChange).toHaveBeenCalledTimes(1);
  });

  it("the page closes: the toast closes and a late Undo sends nothing", async () => {
    const { unmount } = render(<Harness />);
    fireEvent.click(screen.getByTestId("stage-move-next"));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    const undo = lastToast()[1].action!.onClick;
    unmount();
    expect(toast.dismiss).toHaveBeenCalledWith("toast-1");
    await act(async () => { undo(); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("⌄ menu + check before big moves", () => {
  it("lists every stage with a search box; the current one is greyed and says Current, Rejected comes last under 'Ended' (EDGEX-269)", async () => {
    render(<Harness />);
    await openMenu();
    expect(screen.getByPlaceholderText("Move to…")).toBeInTheDocument();
    const items = screen.getAllByRole("option");
    expect(items.map((i) => i.textContent)).toEqual(["Need to StartCurrent", "Shortlisted", "Applied", "Enrolled", "Rejected"]);
    expect(items[0]).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByText("Ended")).toBeInTheDocument();
  });

  it("typing in the search box filters the stages", async () => {
    render(<Harness />);
    await openMenu();
    fireEvent.change(screen.getByPlaceholderText("Move to…"), { target: { value: "short" } });
    expect(screen.getAllByRole("option").map((i) => i.textContent)).toEqual(["Shortlisted"]);
  });

  it("each item shows the stage's own colour dot (EDGEX-216 item 5)", async () => {
    render(<Harness />);
    await openMenu();
    for (const i of screen.getAllByRole("option")) {
      const dot = within(i).getByTestId("stage-menu-dot");
      expect(dot.style.backgroundColor).toBe("rgb(0, 0, 0)"); // STAGES use color "#000"
      expect(dot.className).toContain("size-2");
    }
  });

  it("Rejected asks first; Cancel sends nothing; confirming moves", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await openMenu();
    fireEvent.click(option(/Rejected/));
    const dialog = await screen.findByTestId("stage-move-confirm");
    expect(dialog).toHaveTextContent("Move to Rejected?");
    expect(dialog).toHaveTextContent("This ends the application. You can move it back later.");
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByTestId("stage-move-confirm")).toBeNull());
    expect(fetchMock).not.toHaveBeenCalled();

    await openMenu();
    fireEvent.click(option(/Rejected/));
    await screen.findByTestId("stage-move-confirm");
    fireEvent.click(screen.getByRole("button", { name: "Move to Rejected" }));
    await waitFor(() => expect(onChange).toHaveBeenCalledWith("rej", "rej"));
    expect(patches().map((p) => p[2])).toEqual([{ stage_id: "rej" }]);
  });

  it("a skip and a step back ask first with their own line", async () => {
    const { unmount } = render(<Harness />);
    await openMenu();
    fireEvent.click(option(/Applied/));
    expect(await screen.findByTestId("stage-move-confirm")).toHaveTextContent("This skips from Need to Start to Applied.");
    unmount();
    render(<Harness start="s2" />);
    await openMenu();
    fireEvent.click(option(/Need to Start/));
    expect(await screen.findByTestId("stage-move-confirm")).toHaveTextContent("This goes back from Applied to Need to Start.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("on an ended stage there is no blue button: a muted 'Ended · X' line, Revert and Move to… (EDGEX-234)", () => {
    render(<Harness start="rej" />);
    expect(screen.queryByTestId("stage-move-next")).toBeNull();
    expect(screen.getByTestId("stage-move-ended")).toHaveTextContent("Ended · Rejected");
    expect(screen.getByTestId("stage-move-revert")).toHaveTextContent("Revert to Applied");
    expect(screen.getByTestId("stage-move-menu")).toHaveTextContent("Move to…");
    cleanup();
    // A won stage is a success: green "final stage" line, no "Ended" / "reopen" wording.
    render(<Harness start="won" />);
    expect(screen.queryByTestId("stage-move-next")).toBeNull();
    expect(screen.getByTestId("stage-move-won")).toHaveTextContent("Enrolled · final stage");
    expect(screen.queryByTestId("stage-move-ended")).toBeNull();
    expect(screen.getByTestId("stage-move-block")).not.toHaveTextContent("reopen");
    expect(screen.getByTestId("stage-move-revert")).toBeInTheDocument();
  });

  it("on the last active stage the button is greyed out and does nothing; Revert still works (EDGEX-234)", async () => {
    render(<Harness start="s2" />);
    const btn = screen.getByTestId("stage-move-next");
    expect(btn).toBeDisabled();
    fireEvent.click(btn);
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("stage-move-revert"));
    expect(await screen.findByTestId("stage-move-confirm")).toHaveTextContent("This goes back from Applied to Shortlisted.");
  });

  it("the first stage shows Revert greyed out, 'Already at the first stage' on hover (EDGEX-269)", () => {
    render(<Harness start="s0" />);
    const revert = screen.getByTestId("stage-move-revert");
    expect(revert).toBeDisabled();
    expect(revert).toHaveAttribute("title", "Already at the first stage");
    fireEvent.click(revert);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("any later stage: Revert is enabled and names the previous stage (EDGEX-269)", () => {
    render(<Harness start="s1" />);
    const revert = screen.getByTestId("stage-move-revert");
    expect(revert).toBeEnabled();
    expect(revert).toHaveTextContent("Revert to Need to Start");
  });

  it("one Stage card: stage name on a tinted top, 'Next: X', then the buttons (EDGEX-269)", () => {
    render(<Harness start="s1" />);
    const card = screen.getByRole("region", { name: "Stage" });
    expect(within(card).getByTestId("stage-card-name")).toHaveTextContent("Shortlisted");
    expect(card).toHaveTextContent("Next: Applied");
    expect(within(card).getByTestId("stage-move-next")).toBeInTheDocument();
    expect(within(card).getByTestId("stage-move-menu")).toBeInTheDocument();
  });

  it("without edit rights a request does nothing", () => {
    render(<Harness canManage={false} />);
    fireEvent.click(screen.getByTestId("stage-move-next"));
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
