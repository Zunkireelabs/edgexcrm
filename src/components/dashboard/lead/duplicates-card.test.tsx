// @vitest-environment jsdom
// EDGEX-325: each possible duplicate has a real "View lead" link that opens in a new tab.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { PossibleDuplicatesCard } from "./lead-tabs";
import type { Lead } from "@/types/database";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("PossibleDuplicatesCard", () => {
  it("links to the other lead beside Merge and Dismiss", async () => {
    const other_lead = { id: "other", first_name: "Ravi", last_name: null, email: null, phone: null, created_at: "2026-01-01T00:00:00Z" };
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => ({ data: [{ id: "s1", reason: "phone", other_lead }] }) })));
    render(<PossibleDuplicatesCard lead={{ id: "me" } as Lead} />);
    const link = await screen.findByRole("link", { name: "View lead" });
    expect(link).toHaveAttribute("href", "/leads/other");
    expect(link).toHaveAttribute("target", "_blank");
    expect(screen.getByRole("button", { name: "Merge" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Dismiss" })).toBeInTheDocument();
  });
});
