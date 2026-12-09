// @vitest-environment jsdom
//
// EDGEX-224 part 3a: a stray click outside a Dialog or Sheet never closes it (only ×, Cancel, Esc do).
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState, type ComponentProps } from "react";
import { Dialog, DialogContent, DialogTitle } from "./dialog";
import { Sheet, SheetContent, SheetTitle } from "./sheet";

afterEach(cleanup);

/** Radix attaches its outside-pointerdown listener on the next tick, so wait before clicking. */
async function clickOutside() {
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  await act(async () => {
    fireEvent.pointerDown(document.body);
    fireEvent.mouseDown(document.body);
    fireEvent.pointerUp(document.body);
    fireEvent.click(document.body);
  });
}

function DialogHarness(props: Partial<ComponentProps<typeof DialogContent>>) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <p>state:{open ? "open" : "closed"}</p>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent aria-describedby={undefined} {...props}>
          <DialogTitle>Draft</DialogTitle>
        </DialogContent>
      </Dialog>
    </>
  );
}

function SheetHarness(props: Partial<ComponentProps<typeof SheetContent>>) {
  const [open, setOpen] = useState(true);
  return (
    <>
      <p>state:{open ? "open" : "closed"}</p>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent aria-describedby={undefined} {...props}>
          <SheetTitle>Add lead</SheetTitle>
        </SheetContent>
      </Sheet>
    </>
  );
}

describe.each([
  ["DialogContent", DialogHarness],
  ["SheetContent", SheetHarness],
] as const)("%s outside click", (_name, Harness) => {
  it("does not close on an outside click", async () => {
    render(<Harness />);
    await clickOutside();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(screen.getByText("state:open")).toBeTruthy();
  });

  it("still closes with Escape", async () => {
    render(<Harness />);
    await act(async () => { fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }); });
    expect(screen.getByText("state:closed")).toBeTruthy();
  });

  it("still closes with the × button", async () => {
    render(<Harness {...({ look: "v2" } as object)} />);
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Close" })); });
    expect(screen.getByText("state:closed")).toBeTruthy();
  });

  it("closes on an outside click when dismissOnOutsideClick is set", async () => {
    render(<Harness dismissOnOutsideClick />);
    await clickOutside();
    expect(screen.getByText("state:closed")).toBeTruthy();
  });

  it("still runs the consumer's own onInteractOutside", async () => {
    const own = vi.fn();
    render(<Harness onInteractOutside={own} />);
    await clickOutside();
    expect(own).toHaveBeenCalled();
    expect(screen.getByText("state:open")).toBeTruthy();
  });
});
