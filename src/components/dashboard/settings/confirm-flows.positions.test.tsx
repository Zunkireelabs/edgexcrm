// @vitest-environment jsdom
import { afterEach, describe, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { PositionsManager } from "./positions-manager";
import { expectCancelThenConfirm, fakeRow, makeFetch, openConfirmFromRow } from "@/components/ui/confirm-test-utils";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("PositionsManager delete pop-up (EDGEX-200)", () => {
  it("Cancel does not call the API; Confirm calls it once", async () => {
    const pos = fakeRow({ id: "p1", name: "Counselor", member_count: 0, nav: { mode: "all" }, dashboard: { widgets: { mode: "all" } }, scope: "own", is_system: false });
    const fetchMock = makeFetch([pos]);
    vi.stubGlobal("fetch", fetchMock);
    render(<PositionsManager navCatalog={[]} widgetCatalog={[]} />);
    await expectCancelThenConfirm({ open: () => openConfirmFromRow("Counselor"), fetchMock, urlPart: "/api/v1/positions/p1" });
  });
});
