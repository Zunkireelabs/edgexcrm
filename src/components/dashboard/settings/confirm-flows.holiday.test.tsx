// @vitest-environment jsdom
import { afterEach, describe, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { HolidayCalendarsManager } from "./holiday-calendars-manager";
import { expectCancelThenConfirm, fakeRow, makeFetch, openConfirmFromRow } from "@/components/ui/confirm-test-utils";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("HolidayCalendarsManager delete pop-up (EDGEX-200)", () => {
  it("Cancel does not call the API; Confirm calls it once", async () => {
    const fetchMock = makeFetch([fakeRow({ id: "r1", name: "New Year", holiday_date: "2026-01-01", branch_id: null, inherited: false })]);
    vi.stubGlobal("fetch", fetchMock);
    render(<HolidayCalendarsManager />);
    await expectCancelThenConfirm({ open: () => openConfirmFromRow("New Year"), fetchMock, urlPart: "/api/v1/leave/holidays/r1" });
  });
});
