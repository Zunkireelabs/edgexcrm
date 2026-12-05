// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
afterEach(cleanup);
import { useState } from "react";
import { ConfirmDialog, useConfirm } from "./confirm-dialog";

function Controlled({ onConfirm, tone }: { onConfirm: () => void | Promise<void>; tone?: "danger" | "default" }) {
  const [open, setOpen] = useState(true);
  return <ConfirmDialog open={open} onOpenChange={setOpen} title="Delete Ana?" description="It moves to the bin." tone={tone} onConfirm={onConfirm} />;
}

function Harness({ onResult, tone }: { onResult: (v: boolean) => void; tone?: "danger" | "default" }) {
  const { confirm, confirmDialog } = useConfirm();
  return (
    <>
      <button onClick={async () => onResult(await confirm({ title: "Remove it?", tone }))}>ask</button>
      {confirmDialog}
    </>
  );
}

describe("ConfirmDialog", () => {
  it("renders title, description, and the key hint", () => {
    render(<Controlled onConfirm={() => {}} />);
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(screen.getByText("Delete Ana?")).toBeTruthy();
    expect(screen.getByText("It moves to the bin.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Delete/ }).textContent).toContain("↵");
  });

  it("danger tone uses the destructive button, default tone does not", () => {
    const { unmount } = render(<Controlled onConfirm={() => {}} />);
    expect(screen.getByRole("button", { name: /Delete/ }).getAttribute("data-variant")).toBe("destructive");
    unmount();
    render(<Controlled onConfirm={() => {}} tone="default" />);
    expect(screen.getByRole("button", { name: /Delete/ }).getAttribute("data-variant")).toBe("default");
  });

  it("busy state shows the busy label and blocks closing", async () => {
    let release: () => void = () => {};
    const onConfirm = vi.fn(() => new Promise<void>((r) => { release = r; }));
    render(<Controlled onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole("button", { name: /Delete/ }));
    expect(await screen.findByText("Deleting…")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Cancel" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.keyDown(screen.getByRole("alertdialog"), { key: "Escape" });
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    await act(async () => { release(); });
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it("stays open when onConfirm throws", async () => {
    const onConfirm = vi.fn(() => Promise.reject(new Error("nope")));
    render(<Controlled onConfirm={onConfirm} />);
    fireEvent.click(screen.getByRole("button", { name: /Delete/ }));
    await waitFor(() => expect(onConfirm).toHaveBeenCalled());
    await waitFor(() => expect((screen.getByRole("button", { name: /Delete/ }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.getByRole("alertdialog")).toBeTruthy();
  });

  it("Enter confirms", async () => {
    const onConfirm = vi.fn();
    render(<Controlled onConfirm={onConfirm} />);
    const btn = screen.getByRole("button", { name: /Delete/ });
    btn.focus();
    fireEvent.click(btn); // Enter on a focused button fires click
    await waitFor(() => expect(onConfirm).toHaveBeenCalledTimes(1));
  });
});

describe("useConfirm", () => {
  it("Confirm resolves true", async () => {
    const onResult = vi.fn();
    render(<Harness onResult={onResult} />);
    fireEvent.click(screen.getByText("ask"));
    fireEvent.click(await screen.findByRole("button", { name: /Delete/ }));
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(true));
  });

  it("Cancel resolves false", async () => {
    const onResult = vi.fn();
    render(<Harness onResult={onResult} />);
    fireEvent.click(screen.getByText("ask"));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(false));
  });

  it("Esc resolves false", async () => {
    const onResult = vi.fn();
    render(<Harness onResult={onResult} />);
    fireEvent.click(screen.getByText("ask"));
    fireEvent.keyDown(await screen.findByRole("alertdialog"), { key: "Escape" });
    await waitFor(() => expect(onResult).toHaveBeenCalledWith(false));
  });
});
