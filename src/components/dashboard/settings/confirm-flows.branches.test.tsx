// @vitest-environment jsdom
import { afterEach, describe, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { BranchesManager } from "./branches-manager";
import { expectCancelThenConfirm, fakeRow, makeFetch, openConfirmFromRow } from "@/components/ui/confirm-test-utils";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("BranchesManager delete pop-up (EDGEX-200)", () => {
  it("Cancel does not call the API; Confirm calls it once", async () => {
    const fetchMock = makeFetch([fakeRow({ id: "r1", name: "Branch One", manager_id: null, user_count: 0, lead_count: 0 })]);
    vi.stubGlobal("fetch", fetchMock);
    render(<BranchesManager maxBranches={5} />);
    await expectCancelThenConfirm({ open: () => openConfirmFromRow("Branch One"), fetchMock, urlPart: "/api/v1/branches/r1" });
  });
});
