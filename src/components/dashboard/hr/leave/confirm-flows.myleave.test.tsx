// @vitest-environment jsdom
import { afterEach, describe, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { MyLeavePanel } from "./my-leave-panel";
import { expectCancelThenConfirm, makeFetch, openConfirmFromRow } from "@/components/ui/confirm-test-utils";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }), usePathname: () => "/x", useSearchParams: () => new URLSearchParams() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("MyLeavePanel cancel-request pop-up (EDGEX-200)", () => {
  it("Cancel keeps the request; Confirm sends the cancel once", async () => {
    const req = { id: "r1", leave_types: { name: "Annual leave" }, start_date: "2026-02-01", end_date: "2026-02-01", total_days: 1, approval_status: "pending", reason: null, created_at: "2026-01-01T00:00:00Z" };
    const fetchMock = makeFetch([], { "/leave/balances": { data: [] }, "/leave/requests?scope=mine": { data: [req] } });
    vi.stubGlobal("fetch", fetchMock);
    render(<MyLeavePanel sheetOpen={false} setSheetOpen={() => {}} />);
    await expectCancelThenConfirm({ open: () => openConfirmFromRow("Annual leave"), fetchMock, urlPart: "/api/v1/leave/requests/r1", method: "PATCH" });
  });
});
