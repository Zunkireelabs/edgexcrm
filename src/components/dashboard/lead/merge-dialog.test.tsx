// @vitest-environment jsdom

// EDGEX-223: the Merge dialog crashed the student page ("Maximum call stack size exceeded") because its local
// formatDate called itself. It now uses the shared formatDate from @/lib/date.

import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { toast } from "sonner";
import { MergeDialog } from "./merge-dialog";
import { formatDate } from "@/lib/date";
import type { Lead } from "@/types/database";

const row = (l: Lead, extra: object) => ({ ...l, assignee: null, result: { assignee: null }, ...extra });
const preview = () => ({
  suggested_id: "lead-new",
  leads: [
    row(NEWER, { stage: "Applications", assignee: "Dina", applications: 2, consent_signed: true, result: { stage: "Applications", assignee: "Dina" } }),
    row(OLDER, { stage: "Qualified", applications: 0, consent_signed: false, result: { stage: "Applications", assignee: "Dina" } }),
  ],
});
const respond = (ok: boolean) => vi.stubGlobal("fetch", vi.fn(async () => ({ ok, json: async () => ({ data: preview() }) })));
const mergeButton = () => screen.getByRole("button", { name: "Merge leads" });

beforeEach(() => respond(true));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const lead = (id: string, first: string, last: string, email: string, created_at: string) =>
  ({ id, first_name: first, last_name: last, email, phone: null, city: null, country: null, created_at }) as unknown as Lead;

// The newer lead is passed first, so the "older is kept" default is really checked.
const NEWER = lead("lead-new", "Asha", "Karki", "asha.new@example.com", "2026-11-20T10:00:00Z");
const OLDER = lead("lead-old", "Asha", "K", "asha@example.com", "2025-03-04T10:00:00Z");

describe("MergeDialog", () => {
  it("opens without crashing and shows both names and both created dates", () => {
    expect(() =>
      render(<MergeDialog leadA={NEWER} leadB={OLDER} open onOpenChange={vi.fn()} />),
    ).not.toThrow();
    expect(screen.getByText("Asha Karki")).toBeInTheDocument();
    expect(screen.getByText("Asha K")).toBeInTheDocument();
    for (const l of [NEWER, OLDER]) {
      const d = formatDate(l.created_at);
      expect(d).not.toBe("—");
      expect(screen.getAllByText(d).length).toBeGreaterThan(0);
    }
    expect(screen.getByText("Mar 4, 2025")).toBeInTheDocument(); // another year: shown with the year
  });

  it("keeps Merge off while loading, then suggests the server's lead and says the result", async () => {
    render(<MergeDialog leadA={NEWER} leadB={OLDER} open onOpenChange={vi.fn()} />);
    expect(mergeButton()).toBeDisabled();
    expect(await screen.findByTestId("merge-result")).toHaveTextContent(
      "Result: one lead in Applications, assigned to Dina, with everything from both leads.",
    );
    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios.find((r) => r.value === "lead-new")!.checked).toBe(true);
    expect(mergeButton()).toBeEnabled();
    for (const word of ["Stage", "Assignee", "Applications", "Consent signed"]) expect(screen.getAllByText(word).length).toBeGreaterThan(0);

    fireEvent.click(radios.find((r) => r.value === "lead-old")!);
    fireEvent.click(mergeButton());
    expect(fetch).toHaveBeenLastCalledWith("/api/v1/leads/merge", expect.objectContaining({ body: JSON.stringify({ canonical_id: "lead-old", absorbed_id: "lead-new" }) }));
  });

  it("does not claim nothing was lost when the connection drops during the merge", async () => {
    render(<MergeDialog leadA={NEWER} leadB={OLDER} open onOpenChange={vi.fn()} />);
    await screen.findByTestId("merge-result");
    vi.mocked(fetch).mockRejectedValueOnce(new Error("offline"));
    fireEvent.click(mergeButton());
    await vi.waitFor(() => expect(toast.error).toHaveBeenCalledWith("We couldn't confirm the merge. Refresh the page to check before trying again."));
  });

  it("says so and keeps Merge off when the leads can't be loaded", async () => {
    respond(false);
    render(<MergeDialog leadA={NEWER} leadB={OLDER} open onOpenChange={vi.fn()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't load the two leads");
    expect(mergeButton()).toBeDisabled();
  });
});
