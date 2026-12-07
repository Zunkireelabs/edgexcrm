// @vitest-environment jsdom
import { afterEach, describe, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { PartnerCollegesManager } from "./partner-colleges-manager";
import { expectCancelThenConfirm, fakeRow, makeFetch, openConfirmFromRow } from "@/components/ui/confirm-test-utils";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("PartnerCollegesManager delete pop-up (EDGEX-200)", () => {
  it("Cancel does not call the API; Confirm calls it once", async () => {
    const fetchMock = makeFetch([fakeRow({ id: "r1", name: "Oxford", country: "UK", website: null, logo_url: null })]);
    vi.stubGlobal("fetch", fetchMock);
    render(<PartnerCollegesManager />);
    await expectCancelThenConfirm({ open: () => openConfirmFromRow("Oxford"), fetchMock, urlPart: "/api/v1/partner-colleges/r1" });
  });
});
