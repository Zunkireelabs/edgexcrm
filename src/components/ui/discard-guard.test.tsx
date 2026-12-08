// @vitest-environment jsdom
//
// EDGEX-224 part 3b: the shared "Discard your changes?" guard.
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "./dialog";
import { Button } from "./button";
import { richTextKey, sameText, sameValues, useChangeSnapshot, useDiscardGuard, visibleText } from "./discard-guard";

afterEach(cleanup);

describe("sameValues", () => {
  it("treats typed-then-deleted as unchanged", () => {
    expect(sameValues({ name: undefined }, { name: "" })).toBe(true);
    expect(sameValues({ name: "" }, {})).toBe(true);
    expect(sameValues({ tags: [] }, { tags: undefined })).toBe(true);
  });
  it("ignores key order and spots real changes", () => {
    expect(sameValues({ a: 1, b: "x" }, { b: "x", a: 1 })).toBe(true);
    expect(sameValues({ a: "x" }, { a: "x " })).toBe(false);
    expect(sameValues({ to: ["a@x.com"] }, { to: ["a@x.com", "b@x.com"] })).toBe(false);
    expect(sameValues({ on: false }, { on: true })).toBe(false);
  });
});

/** A small form: prefilled email, a note field, Save and Cancel. */
function Form({ prefill = "ana@example.com" }: { prefill?: string }) {
  const [open, setOpen] = useState(true);
  const [email, setEmail] = useState(prefill);
  const [note, setNote] = useState("");
  const { isDirty } = useChangeSnapshot({ email, note }, open);
  const guard = useDiscardGuard({ isDirty, onClose: () => setOpen(false) });
  return (
    <>
      <p>state:{open ? "open" : "closed"}</p>
      <Dialog open={open} onOpenChange={guard.onOpenChange}>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>New thing</DialogTitle>
          <input aria-label="Email" value={email} onChange={(e) => setEmail(e.target.value)} />
          <input aria-label="Note" value={note} onChange={(e) => setNote(e.target.value)} />
          <Button onClick={guard.requestClose}>Cancel</Button>
          <Button onClick={() => setOpen(false)}>Save</Button>
        </DialogContent>
      </Dialog>
      {guard.dialog}
    </>
  );
}

const type = (label: string, v: string) => fireEvent.change(screen.getByLabelText(label), { target: { value: v } });
const question = () => screen.queryByRole("alertdialog");
const esc = () => act(async () => { fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" }); });

describe("useDiscardGuard", () => {
  it("closes straight away when nothing changed (prefill is the starting point)", async () => {
    render(<Form />);
    await esc();
    expect(question()).toBeNull();
    expect(screen.getByText("state:closed")).toBeTruthy();
  });

  it("typing then deleting back counts as unchanged", async () => {
    render(<Form />);
    type("Note", "hello");
    type("Note", "");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Cancel" })); });
    expect(question()).toBeNull();
    expect(screen.getByText("state:closed")).toBeTruthy();
  });

  it.each([
    ["Esc", esc],
    ["×", () => act(async () => { fireEvent.click(screen.getByRole("button", { name: "Close" })); })],
    ["Cancel", () => act(async () => { fireEvent.click(screen.getByRole("button", { name: "Cancel" })); })],
  ])("%s asks when something changed", async (_how, close) => {
    render(<Form />);
    type("Note", "half a thought");
    await close();
    expect(question()).toBeTruthy();
    expect(screen.getByText("Discard your changes?")).toBeTruthy();
    expect(screen.getByText("What you typed will be lost.")).toBeTruthy();
    expect(screen.getByText("state:open")).toBeTruthy();
  });

  it("Keep editing has focus, closes only the question and keeps what was typed", async () => {
    render(<Form />);
    type("Note", "half a thought");
    await esc();
    const keep = screen.getByRole("button", { name: "Keep editing" });
    expect(document.activeElement).toBe(keep);
    // The Discard button carries no Enter hint (Enter would press Keep editing).
    expect(screen.getByRole("button", { name: "Discard" }).textContent).toBe("Discard");
    await act(async () => { fireEvent.click(keep); });
    expect(question()).toBeNull();
    expect(screen.getByText("state:open")).toBeTruthy();
    expect((screen.getByLabelText("Note") as HTMLInputElement).value).toBe("half a thought");
  });

  it("Discard closes the pop-up", async () => {
    render(<Form />);
    type("Email", "other@example.com");
    await esc();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Discard" })); });
    expect(screen.getByText("state:closed")).toBeTruthy();
  });

  it("no question after a successful save", async () => {
    render(<Form />);
    type("Note", "done");
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Save" })); });
    expect(question()).toBeNull();
    expect(screen.getByText("state:closed")).toBeTruthy();
  });
});

/** A form that opens through its own trigger button (Radix asks to open via onOpenChange(true)). */
function TriggerForm() {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const { isDirty } = useChangeSnapshot({ note }, open);
  const guard = useDiscardGuard({ isDirty, onClose: () => setOpen(false), onOpen: () => setOpen(true) });
  return (
    <>
      <Dialog open={open} onOpenChange={guard.onOpenChange}>
        <DialogTrigger asChild><Button>Add note</Button></DialogTrigger>
        <DialogContent aria-describedby={undefined}>
          <DialogTitle>Add note</DialogTitle>
          <input aria-label="Note" value={note} onChange={(e) => setNote(e.target.value)} />
        </DialogContent>
      </Dialog>
      {guard.dialog}
    </>
  );
}

describe("useDiscardGuard with a DialogTrigger", () => {
  it("opens on the trigger and still asks on Esc when dirty", async () => {
    render(<TriggerForm />);
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Add note" })); });
    expect(screen.getByRole("dialog")).toBeTruthy();
    type("Note", "something");
    await esc();
    expect(screen.getByText("Discard your changes?")).toBeTruthy();
    await act(async () => { fireEvent.click(screen.getByRole("button", { name: "Discard" })); });
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("visibleText / sameText (rich text compares by its words)", () => {
  it("the same words in different markup count as the same", () => {
    const a = "<p>Hi Sita,</p><p></p>";
    expect(sameText(a, "<p>Hi&nbsp;Sita,</p>")).toBe(true);
    expect(sameText(a, "<p>Hi Sita,<br></p>")).toBe(true);
    expect(sameText(a, '<p class="x" data-a="1">Hi <span>Sita</span>,</p><p><br class="ProseMirror-trailingBreak"></p>')).toBe(true);
    expect(sameText("", "<p></p>")).toBe(true);
    expect(sameText(null, "<p><br></p>")).toBe(true);
  });
  it("block boundaries become a space, inline tags do not split words", () => {
    expect(visibleText("<p>Hi</p><p>Sita</p>")).toBe("Hi Sita");
    expect(visibleText("Hi <b>Si</b>ta &amp; co &#39;24")).toBe("Hi Sita & co '24");
  });
  it("an out-of-range numeric entity never throws (kept as typed)", () => {
    expect(() => visibleText("<p>a &#99999999; &#x110000; b</p>")).not.toThrow();
    expect(visibleText("<p>a &#99999999; b &#x41;</p>")).toBe("a &#99999999; b A");
  });
  it("one changed word is a change", () => {
    expect(sameText("<p>Hi Sita,</p>", "<p>Hi Ram,</p>")).toBe(false);
  });
  it("adding a picture is a change even with no new words", () => {
    expect(sameText("<p>Hi</p>", '<p>Hi</p><img src="https://x/a.png">')).toBe(false);
    expect(richTextKey('<img alt="" src="https://x/a.png">').images).toEqual(["https://x/a.png"]);
  });
  it("a formatting-only edit is not a change (accepted trade-off)", () => {
    expect(sameText("<p>Hi Sita</p>", "<p>Hi <strong>Sita</strong></p>")).toBe(true);
  });
  it("works inside sameValues", () => {
    expect(sameValues({ body: richTextKey("<p>a</p>") }, { body: richTextKey("a<br>") })).toBe(true);
  });
});
