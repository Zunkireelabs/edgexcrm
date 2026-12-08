// @vitest-environment jsdom
// EDGEX-200 (trap 2): closing the sheet with unsaved changes asks with the EdgeX pop-up. The sheet stays open until the
// user answers; only "Discard" closes it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { AddLeadSheet } from "./add-lead-sheet";
import { answerConfirm, makeFetch } from "@/components/ui/confirm-test-utils";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }), usePathname: () => "/leads", useSearchParams: () => new URLSearchParams() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
class RO { observe() {} unobserve() {} disconnect() {} }
beforeEach(() => { vi.stubGlobal("ResizeObserver", RO); vi.stubGlobal("fetch", makeFetch([])); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function setup() {
  const onOpenChange = vi.fn();
  render(<AddLeadSheet open onOpenChange={onOpenChange} tenantId="t1" pipelineId="p1" stages={[]} teamMembers={[]} role="admin" currentUserId="u1" industryId="education_consultancy" />);
  return onOpenChange;
}
const makeDirty = async () => fireEvent.change(await screen.findByLabelText(/Email/i), { target: { value: "ana@example.com" } });

describe("AddLeadSheet discard pop-up (EDGEX-200)", () => {
  it("a clean sheet closes straight away (no pop-up)", async () => {
    const onOpenChange = setup();
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("dirty + Cancel: pop-up opens, the sheet stays open; 'Keep editing' keeps what was typed (EDGEX-224 wording)", async () => {
    const onOpenChange = setup();
    await makeDirty();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    const ask = await screen.findByRole("alertdialog");
    expect(within(ask).getByText("Discard your changes?")).toBeTruthy();
    expect(within(ask).getByText("What you typed will be lost.")).toBeTruthy();
    fireEvent.click(within(ask).getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(onOpenChange).not.toHaveBeenCalled();
    expect((screen.getByLabelText(/Email/i) as HTMLInputElement).value).toBe("ana@example.com");
  });

  it("dirty + Cancel + Discard: closes the sheet once", async () => {
    const onOpenChange = setup();
    await makeDirty();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await answerConfirm("confirm", /^Discard/);
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledTimes(1));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("dirty + Esc on the sheet asks too, and does not close it until Discard", async () => {
    const onOpenChange = setup();
    await makeDirty();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await screen.findByRole("alertdialog");
    expect(onOpenChange).not.toHaveBeenCalled();
    await answerConfirm("confirm", /^Discard/);
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledTimes(1));
  });

  it("typing then deleting back counts as unchanged (EDGEX-224)", async () => {
    const onOpenChange = setup();
    await makeDirty();
    fireEvent.change(screen.getByLabelText(/Email/i), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
