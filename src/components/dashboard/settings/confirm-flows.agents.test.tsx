// @vitest-environment jsdom
import { afterEach, describe, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { AgentsManager } from "./agents-manager";
import { expectCancelThenConfirm, fakeRow, makeFetch, openConfirmFromRow } from "@/components/ui/confirm-test-utils";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("AgentsManager delete pop-up (EDGEX-200)", () => {
  it("Cancel does not delete; Confirm deletes once", async () => {
    const fetchMock = makeFetch([fakeRow({ id: "a1", name: "Agent Smith", email: "a@x.com", phone: "1", commission_rate: null })]);
    vi.stubGlobal("fetch", fetchMock);
    render(<AgentsManager />);
    await expectCancelThenConfirm({ open: () => openConfirmFromRow("Agent Smith"), fetchMock, urlPart: "/api/v1/agents/a1" });
  });
});
