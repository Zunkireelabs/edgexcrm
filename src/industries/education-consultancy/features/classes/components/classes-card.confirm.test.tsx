// @vitest-environment jsdom
import { afterEach, describe, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { ClassesCard } from "./classes-card";
import { expectCancelThenConfirm, makeFetch } from "@/components/ui/confirm-test-utils";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

// Trap 4: the "···" menu closes when an item is chosen; the pop-up must still open afterwards.
async function openFromMenu() {
  const row = (await screen.findByText("IELTS Morning")).closest("tr, li, div[class*='border']") as HTMLElement;
  const trigger = within(row.parentElement ?? row).getAllByRole("button").find((b) => b.getAttribute("aria-haspopup") === "menu")!;
  fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Un-enroll" }));
}

describe("ClassesCard un-enroll pop-up (EDGEX-200)", () => {
  it("Cancel does not call the API; Confirm calls it once", async () => {
    const enrollment = { id: "en1", class_id: "c1", fee_paid: false, fee_amount: null, enrollment_type: "actual", status: "active", created_at: "2026-01-01T00:00:00Z", classes: { id: "c1", name: "IELTS Morning", default_fee: null } };
    const fetchMock = makeFetch([enrollment]);
    vi.stubGlobal("fetch", fetchMock);
    render(<ClassesCard leadId="lead-1" canManage />);
    await expectCancelThenConfirm({ open: openFromMenu, fetchMock, urlPart: "/api/v1/class-enrollments/en1" });
  });
});
