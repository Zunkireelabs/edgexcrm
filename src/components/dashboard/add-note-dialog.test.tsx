// @vitest-environment jsdom
//
// EDGEX-224 part 3f: the Knowledge base "Add a Note" pop-up asks before throwing typed text away.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { AddNoteDialog } from "./add-note-dialog";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function setup() {
  const onClose = vi.fn();
  const onAdded = vi.fn();
  render(<AddNoteDialog open kbId="kb-1" onClose={onClose} onAdded={onAdded} />);
  return { onClose, onAdded };
}
const cancel = () => fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

describe("AddNoteDialog discard question", () => {
  it("nothing typed: Cancel and Esc close straight away", async () => {
    const { onClose } = setup();
    cancel();
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(2));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("typed text: Esc asks; Keep editing keeps it; Discard closes", async () => {
    const { onClose } = setup();
    fireEvent.change(screen.getByLabelText("Content"), { target: { value: "Visa office hours changed" } });
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(await screen.findByRole("alertdialog")).toHaveTextContent("Discard your changes?");
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.getByLabelText("Content")).toHaveValue("Visa office hours changed");
    expect(onClose).not.toHaveBeenCalled();
    cancel();
    fireEvent.click(await screen.findByRole("button", { name: "Discard" }));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("spaces only count as nothing typed", async () => {
    const { onClose } = setup();
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "   " } });
    cancel();
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("after adding the note it closes with no question", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ data: { id: "n1", title: "T", status: "ready", created_at: "" } }) })));
    const { onClose, onAdded } = setup();
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Hours" } });
    fireEvent.change(screen.getByLabelText("Content"), { target: { value: "9 to 5" } });
    fireEvent.click(screen.getByRole("button", { name: "Add Note" }));
    await waitFor(() => expect(onAdded).toHaveBeenCalled());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
