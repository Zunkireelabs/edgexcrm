// @vitest-environment jsdom
import { afterEach, describe, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { LeadTypesManager } from "./manager";
import { expectCancelThenConfirm, fakeRow, makeFetch, openConfirmFromRow } from "@/components/ui/confirm-test-utils";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("LeadTypesManager delete pop-up (EDGEX-200)", () => {
  it("Cancel does not call the API; Confirm calls it once", async () => {
    const fetchMock = makeFetch([fakeRow({ id: "t1", label: "Walk-in", slug: "walk-in", is_default: false })]);
    vi.stubGlobal("fetch", fetchMock);
    render(<LeadTypesManager />);
    await expectCancelThenConfirm({ open: () => openConfirmFromRow("Walk-in"), fetchMock, urlPart: "/api/v1/lead-types/t1" });
  });
});
