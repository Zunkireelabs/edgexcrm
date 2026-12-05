// @vitest-environment jsdom
import { afterEach, describe, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { ProgramsManager } from "./programs-manager";
import { expectCancelThenConfirm, fakeRow, makeFetch, openConfirmFromRow } from "@/components/ui/confirm-test-utils";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("ProgramsManager delete pop-up (EDGEX-200)", () => {
  it("Cancel does not call the API; Confirm calls it once", async () => {
    const fetchMock = makeFetch([fakeRow({ id: "r1", name: "MBA", university_id: "u1", level: "Masters", duration: "1y" })]);
    vi.stubGlobal("fetch", fetchMock);
    render(<ProgramsManager />);
    await expectCancelThenConfirm({ open: () => openConfirmFromRow("MBA"), fetchMock, urlPart: "/api/v1/study-programs/r1" });
  });
});
