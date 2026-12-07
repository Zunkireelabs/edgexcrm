// @vitest-environment jsdom
import { afterEach, describe, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { ClassesManager } from "./classes-manager";
import { expectCancelThenConfirm, fakeRow, makeFetch, openConfirmFromRow } from "@/components/ui/confirm-test-utils";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("ClassesManager delete pop-up (EDGEX-200)", () => {
  it("Cancel does not call the API; Confirm calls it once", async () => {
    const fetchMock = makeFetch([fakeRow({ id: "r1", name: "Class One", code: "C1", fee: null, capacity: null, schedule: null })]);
    vi.stubGlobal("fetch", fetchMock);
    render(<ClassesManager />);
    await expectCancelThenConfirm({ open: () => openConfirmFromRow("Class One"), fetchMock, urlPart: "/api/v1/classes/r1" });
  });
});
