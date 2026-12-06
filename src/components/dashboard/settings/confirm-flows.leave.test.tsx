// @vitest-environment jsdom
import { afterEach, describe, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { LeaveTypesManager } from "./leave-types-manager";
import { expectCancelThenConfirm, fakeRow, makeFetch, openConfirmFromRow } from "@/components/ui/confirm-test-utils";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("LeaveTypesManager delete pop-up (EDGEX-200)", () => {
  it("Cancel does not call the API; Confirm calls it once", async () => {
    const fetchMock = makeFetch([fakeRow({ id: "r1", name: "Casual", default_days: 10, paid: true, code: "CL" })]);
    vi.stubGlobal("fetch", fetchMock);
    render(<LeaveTypesManager />);
    await expectCancelThenConfirm({ open: () => openConfirmFromRow("Casual"), fetchMock, urlPart: "/api/v1/leave/types/r1" });
  });
});
