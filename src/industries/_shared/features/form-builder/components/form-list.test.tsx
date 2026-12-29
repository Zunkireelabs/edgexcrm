// @vitest-environment jsdom
//
// The Forms page: the line under each name, the two numbers, search and filter, and what the buttons do.

import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { answerConfirm } from "@/components/ui/confirm-test-utils";
import type { FormConfig } from "@/types/database";
import { FormList } from "./form-list";
import { FormBuilderPage } from "./form-builder-page";

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}
(global as unknown as { ResizeObserver: typeof ResizeObserverStub }).ResizeObserver = ResizeObserverStub;

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast }));
vi.mock("next/link", () => ({ default: ({ children, prefetch, ...p }: React.ComponentProps<"a"> & { prefetch?: boolean }) => <a data-prefetch={String(prefetch)} {...p}>{children}</a> }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ back: vi.fn(), push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("@/components/ui/dropdown-menu", () => ({
  DropdownMenu: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuTrigger: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DropdownMenuItem: ({ children, onClick, asChild }: { children: React.ReactNode; onClick?: () => void; asChild?: boolean }) =>
    asChild ? <>{children}</> : <button onClick={onClick}>{children}</button>,
}));
vi.mock("./submissions-tab", () => ({ SubmissionsTab: () => <div>the answers</div> }));

const form = (id: string, name: string, on = true) => ({ id, name, slug: id, is_active: on, steps: [], branding: {} }) as unknown as FormConfig;
const FORMS = [form("web", "Website enquiry"), form("quiet", "Education expo"), form("new", "Test prep"), form("old", "Old contact", false)];
const COUNTS = { web: { total: 1229, last30d: 184 }, quiet: { total: 94, last30d: 0 }, old: { total: 71, last30d: 0 } };

const show = (forms = FORMS, counts: typeof COUNTS | Record<string, never> | null = COUNTS) =>
  render(<FormList forms={forms} tenantSlug="acme" submissionCounts={counts} keys={<input aria-label="new key" />} />);
const rowOf = (name: string) => screen.getAllByTestId("form-row").find((r) => within(r).queryByRole("heading", { name }))!;

let calls: { url: string; method?: string }[];
const writeText = vi.fn();
beforeEach(() => {
  calls = [];
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  writeText.mockReset().mockResolvedValue(undefined);
  globalThis.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(url), method: init?.method });
    return { ok: true, json: async () => ({ data: form("copy", "Website enquiry (copy)", false) }) } as Response;
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("what each form says", () => {
  it("says used, quiet, never used and switched off", () => {
    show();
    expect(rowOf("Website enquiry")).toHaveTextContent("Filled in 184 times in the last 30 days. 1,229 in total.");
    expect(rowOf("Education expo")).toHaveTextContent("No answers in the last 30 days. 94 in total.");
    expect(rowOf("Test prep")).toHaveTextContent("No answers yet.");
    expect(rowOf("Old contact")).toHaveTextContent("Switched off. Filled in 71 times before.");
  });

  it("shows no numbers and no count lines when the counts could not be read", () => {
    show(FORMS, null);
    expect(screen.queryByText("Most used form")).toBeNull();
    expect(screen.queryByText(/No answers/)).toBeNull();
    expect(screen.queryByText(/in total/)).toBeNull();
  });

  it("names the most used form; a tie goes to the higher total, then the name; all 0 is 'None yet'", () => {
    const tie = [form("b", "Bravo"), form("a", "Alpha"), form("c", "Charlie")];
    show(tie, { b: { total: 5, last30d: 2 }, a: { total: 5, last30d: 2 }, c: { total: 4, last30d: 2 } } as never);
    expect(screen.getByText("Most used form").closest("[data-look]")).toHaveTextContent("Alpha");
    cleanup();
    show(tie, { c: { total: 9, last30d: 0 } } as never);
    expect(screen.getByText("None yet")).toBeInTheDocument();
  });

  it("has no numbers, and keeps More tools, with no forms", () => {
    show([]);
    expect(screen.getByText("No forms yet")).toBeInTheDocument();
    expect(screen.queryByText("Most used form")).toBeNull();
    expect(screen.getByRole("link", { name: "Make a link" })).toHaveAttribute("href", "/forms/utm-builder");
  });
});

describe("search and filter", () => {
  it("narrows by name and On/Off, and can be cleared", () => {
    show();
    fireEvent.click(screen.getByRole("radio", { name: /^Off/ }));
    expect(screen.getAllByTestId("form-row")).toHaveLength(1);
    fireEvent.change(screen.getByLabelText("Search by name"), { target: { value: "website" } });
    fireEvent.click(screen.getByRole("button", { name: "Clear search and filter" }));
    expect(screen.getAllByTestId("form-row")).toHaveLength(4);
  });
});

describe("buttons", () => {
  it("copies the public address, and never claims a failed copy worked", async () => {
    show();
    fireEvent.click(screen.getByRole("button", { name: "Copy link of Website enquiry" }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith("Link copied"));
    expect(writeText).toHaveBeenCalledWith(`${window.location.origin}/form/acme/web`);
    writeText.mockRejectedValue(new Error("no"));
    toast.success.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "Copy link of Website enquiry" }));
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("opens the answers, and offers Open and Switch off only while the form is on", () => {
    show();
    expect(screen.getByRole("link", { name: "See answers of Website enquiry" })).toHaveAttribute("href", "/forms/web?tab=submissions");
    expect(within(rowOf("Website enquiry")).getByRole("button", { name: "Open the form" })).toBeInTheDocument();
    expect(within(rowOf("Old contact")).queryByRole("button", { name: "Open the form" })).toBeNull();
    expect(within(rowOf("Old contact")).queryByRole("button", { name: "Switch off" })).toBeNull();
    expect(within(rowOf("Old contact")).queryByRole("button", { name: /Copy link/ })).toBeNull();
  });

  it("asks before switching off, not before switching on", async () => {
    show();
    fireEvent.click(within(rowOf("Website enquiry")).getByRole("button", { name: "Switch off" }));
    await screen.findByText("Switch off this form?");
    await answerConfirm("cancel");
    expect(calls).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Switch on Old contact" }));
    await waitFor(() => expect(calls).toEqual([{ url: "/api/v1/form-configs/old", method: "PATCH" }]));
  });

  it("keeps the numbers, filters and rows right after a copy, a switch and a delete", async () => {
    show();
    fireEvent.click(within(rowOf("Website enquiry")).getByRole("button", { name: "Make a copy" }));
    await waitFor(() => expect(screen.getAllByTestId("form-row")).toHaveLength(5));
    expect(rowOf("Website enquiry (copy)")).toHaveTextContent("Switched off. No answers yet.");
    expect(screen.getByRole("radio", { name: /^Off/ })).toHaveTextContent("2");
    fireEvent.click(within(rowOf("Website enquiry")).getByRole("button", { name: "Delete" }));
    await screen.findByText("Delete Website enquiry?");
    await answerConfirm("confirm", /Delete/);
    await waitFor(() => expect(screen.getAllByTestId("form-row")).toHaveLength(4));
    expect(screen.getByText("Filled in, last 30 days").closest("[data-look]")).toHaveTextContent("0");
    expect(screen.getByText("None yet")).toBeInTheDocument();
  });

  it("keeps the website keys closed at first, and keeps what is in them when hidden", () => {
    show();
    expect(screen.queryByLabelText("new key")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show keys" }));
    fireEvent.change(screen.getByLabelText("new key"), { target: { value: "secret" } });
    fireEvent.click(screen.getByRole("button", { name: "Hide keys" }));
    fireEvent.click(screen.getByRole("button", { name: "Show keys" }));
    expect(screen.getByLabelText("new key")).toHaveValue("secret");
  });
});

describe("the editor's ?tab=", () => {
  const editor = (initialTab?: string) =>
    render(<FormBuilderPage formConfig={{ ...form("web", "Website enquiry"), steps: [] }} tenantSlug="acme" initialTab={initialTab} />);
  const selected = () => screen.getAllByRole("tab").find((t) => t.getAttribute("aria-selected") === "true")!;

  it("opens Submissions when asked, else the first tab", () => {
    editor("submissions");
    expect(selected()).toHaveTextContent("Submissions");
    for (const value of [undefined, "nonsense", "sms-autoresponder"]) {
      cleanup();
      editor(value);
      expect(selected()).toBe(screen.getAllByRole("tab")[0]);
    }
  });
});
