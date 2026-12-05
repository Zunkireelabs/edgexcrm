// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { LeadDetailV2 } from "./lead-detail-v2";
import { answerConfirm, deleteCalls, makeFetch } from "@/components/ui/confirm-test-utils";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn(), back: vi.fn() }), usePathname: () => "/leads/lead-1", useSearchParams: () => new URLSearchParams() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
class RO { observe() {} unobserve() {} disconnect() {} }

// The Delete action sits in the contact card's "···" menu; the pop-up must open after the menu closes.
async function openFromMenu() {
  for (const trigger of screen.getAllByRole("button").filter((b) => b.getAttribute("aria-haspopup") === "menu")) {
    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
    const item = screen.queryByRole("menuitem", { name: /Delete/ });
    if (item) { fireEvent.click(item); return; }
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  }
  throw new Error("Delete menu item not found");
}

const lead = { id: "lead-1", tenant_id: "t", first_name: "Ana", last_name: "Sharma", email: "a@x.com", phone: null, status: "new", assigned_to: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", custom_fields: {}, tags: [], display_id: "L-1" };

describe("LeadDetailV2 delete pop-up (EDGEX-200)", () => {
  it("Cancel does not delete the lead; Confirm deletes it once", async () => {
    const fetchMock = makeFetch([], {});
    vi.stubGlobal("fetch", fetchMock);
    vi.stubGlobal("ResizeObserver", RO);
    render(
      <LeadDetailV2
        lead={lead as never} notes={[]} checklists={[]} activities={[]} submissionHistory={[]} stages={[]}
        tenant={{ id: "t", name: "T" } as never} role="admin" userId="u1" industry={null as never} entity={null as never}
        canEditLeads canAssign={false} leadScope="all" memberNames={{}} assignableMembers={[]} nextPositionMembers={[]}
        canManageApplications={false} canManageApplicationPanel={false} canEnroll={false} leadLists={[]} activeLeadLists={[]}
        classesActive={false} applicationsActive={false} checkInActive={false} documentsActive={false} projectBoardEnabled={false}
        {...({} as object)}
      />,
    );
    await screen.findByText("Ana Sharma", { exact: false });
    await openFromMenu();
    await answerConfirm("cancel");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(deleteCalls(fetchMock, "DELETE", "/api/v1/leads/lead-1")).toHaveLength(0);
    await openFromMenu();
    await answerConfirm("confirm");
    await waitFor(() => expect(deleteCalls(fetchMock, "DELETE", "/api/v1/leads/lead-1")).toHaveLength(1));
  });
});
