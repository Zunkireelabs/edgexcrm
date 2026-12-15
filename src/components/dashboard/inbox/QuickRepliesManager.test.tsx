// @vitest-environment jsdom
// EDGEX-287: the admin manager — failures keep the text, a failed delete stays open, closing a changed form asks first.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { useState } from "react";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

const toastError = vi.hoisted(() => vi.fn());
vi.mock("sonner", () => ({ toast: { error: toastError } }));

import { QuickRepliesManager, type QuickReply } from "./QuickRepliesManager";

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const LIST: QuickReply[] = [{ id: "q1", title: "Office address", body: "We are at Putalisadak." }];

function Harness({ initial = LIST, failed = false, reload = vi.fn(async () => {}) }: { initial?: QuickReply[] | null; failed?: boolean; reload?: () => Promise<void> }) {
  const [open, setOpen] = useState(true);
  const [list, setList] = useState<QuickReply[] | null>(initial);
  return <QuickRepliesManager open={open} onOpenChange={setOpen} list={list} failed={failed} onChange={setList} reload={reload} />;
}
const stub = (impl: () => unknown) => vi.stubGlobal("fetch", vi.fn(impl));
const fillNew = () => {
  fireEvent.click(screen.getByRole("button", { name: /Add/ }));
  fireEvent.change(screen.getByLabelText("Title"), { target: { value: "Fees" } });
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "See the fee sheet." } });
};

describe("QuickRepliesManager", () => {
  it("a saved reply shows in the list straight away", async () => {
    stub(async () => ({ ok: true, json: async () => ({ data: { id: "q2", title: "Fees", body: "See the fee sheet." } }) }));
    render(<Harness />);
    fillNew();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("Fees")).toBeInTheDocument();
    expect(screen.getByText("Office address")).toBeInTheDocument();
  });
  it.each([
    ["a bad status", () => ({ ok: false, status: 500, json: async () => ({}) })],
    ["a rejected fetch (offline)", () => Promise.reject(new Error("offline"))],
  ])("a failed save (%s) shows the error and keeps the typed text", async (_n, impl) => {
    stub(impl as () => unknown);
    render(<Harness />);
    fillNew();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Fees");
    expect((screen.getByLabelText("Message") as HTMLTextAreaElement).value).toBe("See the fee sheet.");
  });
  it.each([
    ["a bad status", () => ({ ok: false, status: 500, json: async () => ({}) })],
    ["a rejected fetch (offline)", () => Promise.reject(new Error("offline"))],
  ])("a failed delete (%s) keeps the confirm box open and the row in the list", async (_n, impl) => {
    stub(impl as () => unknown);
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: "Delete Office address" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Delete/ }));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(screen.getByText("Delete this quick reply?")).toBeInTheDocument();
    expect(screen.getAllByText("Office address").length).toBeGreaterThan(0);
  });
  it("a failed load says so with Try again, and offers no Add", () => {
    const reload = vi.fn(async () => {});
    render(<Harness initial={null} failed reload={reload} />);
    expect(screen.getByText(/Couldn't load quick replies/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Add/ })).toBeNull();
    fireEvent.click(screen.getByText("Try again"));
    expect(reload).toHaveBeenCalled();
  });
  it("Add stays hidden while the list is still loading", () => {
    render(<Harness initial={null} />);
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Add/ })).toBeNull();
  });
  it("Cancel on a changed form asks first; Keep editing keeps the text, an unchanged form closes without a question", async () => {
    render(<Harness />);
    fillNew();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("Discard your changes?")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByText("Discard your changes?")).toBeNull());
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("Fees");
    // untouched form
    fireEvent.change(screen.getByLabelText("Title"), { target: { value: "" } });
    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "" } });
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.getByText("Office address")).toBeInTheDocument());
    expect(screen.queryByText("Discard your changes?")).toBeNull();
  });
  it("closing the dialog with Esc while the form is changed asks first", async () => {
    render(<Harness />);
    fillNew();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(await screen.findByText("Discard your changes?")).toBeInTheDocument();
    expect(screen.getByRole("dialog", { hidden: true })).toBeInTheDocument();
  });
});
