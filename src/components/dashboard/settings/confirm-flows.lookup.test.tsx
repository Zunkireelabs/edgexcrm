// @vitest-environment jsdom
import { afterEach, describe, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { LookupTableManager } from "./lookup-table-manager";
import { GlobeIcon } from "@/components/icons";
import { expectCancelThenConfirm, fakeRow, makeFetch, openConfirmFromRow } from "@/components/ui/confirm-test-utils";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("LookupTableManager delete pop-up (EDGEX-200)", () => {
  it("Cancel does not call the API; Confirm calls it once", async () => {
    const fetchMock = makeFetch([fakeRow({ id: "r1", name: "Nepal" })]);
    vi.stubGlobal("fetch", fetchMock);
    render(<LookupTableManager id="countries" title="Countries" icon={GlobeIcon} apiPath="/api/v1/countries" itemLabel="Country" description="d" namePlaceholder="n" descriptionPlaceholder="d" emptyMessage="none" />);
    await expectCancelThenConfirm({ open: () => openConfirmFromRow("Nepal"), fetchMock, urlPart: "/api/v1/countries/r1" });
  });
});
