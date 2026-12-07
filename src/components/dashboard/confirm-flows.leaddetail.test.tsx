// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LeadDetail } from "./lead-detail";
import { answerConfirm, deleteCalls, makeFetch } from "@/components/ui/confirm-test-utils";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn(), back: vi.fn() }), usePathname: () => "/x", useSearchParams: () => new URLSearchParams() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const lead = { id: "lead-1", first_name: "Ana", last_name: "Sharma", email: "a@x.com", phone: null, status: "new", assigned_to: null, created_at: "2026-01-01T00:00:00Z", custom_fields: {}, tags: [] };

describe("LeadDetail (legacy) delete pop-up (EDGEX-200)", () => {
  it("Cancel does not delete the lead; Confirm deletes it once", async () => {
    const fetchMock = makeFetch([], { "/api/v1/team": { data: [] } });
    vi.stubGlobal("fetch", fetchMock);
    render(<LeadDetail lead={lead as never} notes={[]} checklists={[]} stages={[]} tenant={{ id: "t" } as never} role="admin" userId="u1" />);
    fireEvent.click(await screen.findByRole("button", { name: /^Delete/ }));
    await answerConfirm("cancel");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(deleteCalls(fetchMock, "DELETE", "/api/v1/leads/lead-1")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: /^Delete/ }));
    await answerConfirm("confirm");
    await waitFor(() => expect(deleteCalls(fetchMock, "DELETE", "/api/v1/leads/lead-1")).toHaveLength(1));
  });
});
