// @vitest-environment jsdom
import { afterEach, describe, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { DashboardSwitcher } from "./dashboard-switcher";
import { expectCancelThenConfirm, makeFetch } from "@/components/ui/confirm-test-utils";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }), usePathname: () => "/x", useSearchParams: () => new URLSearchParams() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("DashboardSwitcher delete pop-up (EDGEX-200)", () => {
  it("Cancel does not delete; Confirm deletes once", async () => {
    const dash = { id: "d1", tenant_id: "t", name: "Sales board", description: null, widgets: [], granted_position_ids: [], sort_order: 0, created_by: null, created_at: "", updated_at: "" };
    const fetchMock = makeFetch([]);
    vi.stubGlobal("fetch", fetchMock);
    render(<DashboardSwitcher dashboards={[dash]} currentDashboard={dash} canManage industryId="education_consultancy" />);
    const open = async () => {
      fireEvent.click(screen.getByTitle("More options"));
      fireEvent.click(await screen.findByRole("button", { name: /^Delete/ }));
    };
    await expectCancelThenConfirm({ open, fetchMock, urlPart: "/api/v1/dashboards/d1" });
  });
});
