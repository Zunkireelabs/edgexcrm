// @vitest-environment jsdom
import { afterEach, describe, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { LeadListsManager } from "./lead-lists-manager";
import { expectCancelThenConfirm, fakeRow, makeFetch, openConfirmFromRow } from "@/components/ui/confirm-test-utils";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }), usePathname: () => "/settings", useSearchParams: () => new URLSearchParams() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("LeadListsManager delete pop-up (EDGEX-200)", () => {
  it("Cancel does not call the API; Confirm calls it once", async () => {
    const row = fakeRow({ id: "l1", name: "Warm leads", slug: "warm", is_system: false, is_archive: false, is_intake: false, access: { mode: "all" }, count: 0, funnel_key: null });
    const fetchMock = makeFetch([row], { "/positions": { data: [] } });
    vi.stubGlobal("fetch", fetchMock);
    render(<LeadListsManager />);
    await expectCancelThenConfirm({ open: () => openConfirmFromRow("Warm leads"), fetchMock, urlPart: "/api/v1/lead-lists/l1" });
  });
});
