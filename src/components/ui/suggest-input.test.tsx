// @vitest-environment jsdom
//
// EDGEX-228: the shared "suggestions as you type" box (filters + application forms).
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { SuggestInput, buildSuggestRows, type SuggestInputProps } from "./suggest-input";

class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: typeof RO }).ResizeObserver = RO;

afterEach(cleanup);

const UNIS = ["University of East London", "London Metropolitan University", "Monash University", "University of Melbourne"];

function Box(props: Partial<SuggestInputProps> & { initial?: string; onValue?: (v: string) => void }) {
  const { initial = "", onValue, ...rest } = props;
  const [value, setValue] = useState(initial);
  return (
    <SuggestInput
      aria-label="University"
      suggestions={UNIS}
      {...rest}
      value={value}
      onChange={(v) => { setValue(v); onValue?.(v); }}
    />
  );
}

const input = () => screen.getByRole("combobox") as HTMLInputElement;
const type = (text: string) => { fireEvent.focus(input()); fireEvent.change(input(), { target: { value: text } }); };
const optionTexts = () => within(screen.getByRole("listbox")).queryAllByRole("option").map((o) => o.textContent);

describe("SuggestInput", () => {
  it("filters by contains, case-insensitive and trimmed", async () => {
    render(<Box />);
    type("  LON ");
    await screen.findByRole("listbox");
    expect(optionTexts()).toEqual(["University of East London", "London Metropolitan University"]);
  });

  it("puts the matched letters in bold", async () => {
    render(<Box />);
    type("lon");
    const list = await screen.findByRole("listbox");
    const bold = [...list.querySelectorAll("b")].map((b) => b.textContent);
    expect(bold).toEqual(["Lon", "Lon"]);
  });

  it("↓ / ↑ move the highlight and Enter picks it", async () => {
    const onValue = vi.fn();
    render(<Box onValue={onValue} />);
    type("lon");
    await screen.findByRole("listbox");
    const active = () => screen.getByRole("listbox").querySelector("[data-active]")?.textContent;
    expect(active()).toBe("University of East London");
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    expect(active()).toBe("London Metropolitan University");
    fireEvent.keyDown(input(), { key: "ArrowDown" }); // stays on the last row
    expect(active()).toBe("London Metropolitan University");
    fireEvent.keyDown(input(), { key: "ArrowUp" });
    expect(active()).toBe("University of East London");
    expect(input()).toHaveAttribute("aria-activedescendant");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(input().value).toBe("University of East London");
    expect(onValue).toHaveBeenLastCalledWith("University of East London");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  });

  it("Esc closes the list but not the Dialog around it", async () => {
    const onOpenChange = vi.fn();
    render(
      <Dialog open onOpenChange={onOpenChange}>
        <DialogContent>
          <DialogTitle>Edit application</DialogTitle>
          <Box />
        </DialogContent>
      </Dialog>,
    );
    type("lon");
    await screen.findByRole("listbox");
    fireEvent.keyDown(input(), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(onOpenChange).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(input().value).toBe("lon");
    // With the list closed, the next Esc is the dialog's.
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("keeps a typed value that isn't in the list (and offers Use \"…\" when asked)", async () => {
    const onValue = vi.fn();
    render(<Box keepTyped onValue={onValue} />);
    type("Btech Hons");
    await screen.findByRole("listbox");
    expect(optionTexts()).toEqual(['Use "Btech Hons"']);
    expect(input().value).toBe("Btech Hons");
    fireEvent.click(screen.getByRole("option", { name: 'Use "Btech Hons"' }));
    expect(input().value).toBe("Btech Hons");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  });

  it("shows the empty text when nothing matches, and the typed text stays the value", async () => {
    render(<Box emptyText="No matches. Apply still searches for what you typed." />);
    type("zzz");
    const list = await screen.findByRole("listbox");
    expect(list).toHaveTextContent("No matches. Apply still searches for what you typed.");
    expect(within(list).queryAllByRole("option")).toHaveLength(0);
    expect(input().value).toBe("zzz");
  });

  it("renders groups in the order given, with their headings and counts", async () => {
    render(
      <Box
        groups={[
          { label: "Programs at University of East London", items: [{ value: "BTech in Computer Science", count: 4 }] },
          { label: "Other programs", items: ["BTech in Civil Engineering", "MSc Data Science"] },
        ]}
      />,
    );
    type("btech");
    const list = await screen.findByRole("listbox");
    const text = list.textContent ?? "";
    expect(text.indexOf("Programs at University of East London")).toBeLessThan(text.indexOf("BTech in Computer Science"));
    expect(text.indexOf("BTech in Computer Science")).toBeLessThan(text.indexOf("Other programs"));
    expect(text.indexOf("Other programs")).toBeLessThan(text.indexOf("BTech in Civil Engineering"));
    expect(text).not.toContain("MSc Data Science");
    expect(within(list).getByRole("option", { name: /BTech in Computer Science/ })).toHaveTextContent("4");
  });

  it("Create row: skipConfirm calls onCreateNew at once (the University flow)", async () => {
    const onCreateNew = vi.fn(async () => {});
    render(<Box onCreateNew={onCreateNew} skipConfirm createLabel="university" />);
    type("New Uni");
    await screen.findByRole("listbox");
    fireEvent.click(screen.getByRole("option", { name: 'Create "New Uni"' }));
    expect(onCreateNew).toHaveBeenCalledWith("New Uni");
  });

  it("Create row: without skipConfirm it asks first (the Program flow)", async () => {
    const onCreateNew = vi.fn(async () => {});
    render(<Box onCreateNew={onCreateNew} createLabel="program" />);
    type("New Program");
    await screen.findByRole("listbox");
    fireEvent.click(screen.getByRole("option", { name: 'Create "New Program"' }));
    expect(await screen.findByText('Create "New Program"?')).toBeInTheDocument();
    expect(onCreateNew).not.toHaveBeenCalled();
  });
});

describe("buildSuggestRows", () => {
  it("no Create / Use row for an exact (case-insensitive) match, and duplicates across groups show once", () => {
    const { picks } = buildSuggestRows([{ items: ["MBA"] }, { items: ["mba", "MBA Finance"] }], "mba", { keep: true });
    expect(picks.map((p) => p.value)).toEqual(["MBA", "MBA Finance"]);
  });
});
