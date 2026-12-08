// @vitest-environment jsdom

// EDGEX-223: the Merge dialog crashed the student page ("Maximum call stack size exceeded") because its local
// formatDate called itself. It now uses the shared formatDate from @/lib/date.

import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { MergeDialog } from "./merge-dialog";
import { formatDate } from "@/lib/date";
import type { Lead } from "@/types/database";

afterEach(() => { cleanup(); });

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

  it("pre-selects the older lead as the one to keep", () => {
    render(<MergeDialog leadA={NEWER} leadB={OLDER} open onOpenChange={vi.fn()} />);
    const radios = screen.getAllByRole("radio") as HTMLInputElement[];
    expect(radios.find((r) => r.value === "lead-old")!.checked).toBe(true);
    expect(radios.find((r) => r.value === "lead-new")!.checked).toBe(false);
  });
});
