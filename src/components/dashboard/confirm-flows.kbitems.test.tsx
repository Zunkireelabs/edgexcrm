// @vitest-environment jsdom
import { afterEach, describe, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { KnowledgeBaseItemsTable } from "./knowledge-base-items-table";
import { expectCancelThenConfirm, makeFetch } from "@/components/ui/confirm-test-utils";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }), usePathname: () => "/x", useSearchParams: () => new URLSearchParams() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

// Trap 4: the "···" menu closes when Delete is chosen; the pop-up must still open afterwards.
async function openFromMenu() {
  const row = (await screen.findByText("Visa checklist")).closest("tr") as HTMLElement;
  const trigger = within(row).getAllByRole("button").find((b) => b.getAttribute("aria-haspopup") === "menu")!;
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitem", { name: /Delete/ }));
}

describe("KnowledgeBaseItemsTable delete pop-up (EDGEX-200)", () => {
  it("Cancel does not delete; Confirm deletes once", async () => {
    const item = { id: "i1", type: "note", title: "Visa checklist", status: "ready", created_at: "2026-01-01T00:00:00Z", content: "x" };
    const fetchMock = makeFetch([item]);
    vi.stubGlobal("fetch", fetchMock);
    render(<KnowledgeBaseItemsTable kbId="kb1" items={[item] as never} isAdmin onDeleted={vi.fn()} onUpdated={vi.fn()} />);
    await expectCancelThenConfirm({ open: openFromMenu, fetchMock, urlPart: "/api/v1/knowledge-bases/kb1/items/i1" });
  });
});
