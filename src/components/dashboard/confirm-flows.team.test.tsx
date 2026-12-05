// @vitest-environment jsdom
import { afterEach, describe, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TeamManagement } from "./team-management";
import { expectCancelThenConfirm, makeFetch, openConfirmFromRow } from "@/components/ui/confirm-test-utils";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }), usePathname: () => "/x", useSearchParams: () => new URLSearchParams() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const member = { id: "m1", user_id: "u2", role: "counselor", position_id: null, branch_id: null, name: "Sam Counselor", email: "sam@x.com", default_hourly_rate: null, cost_rate: null, created_at: "2026-01-01T00:00:00Z", suspended_at: null };
function setup() {
  const fetchMock = makeFetch([], { "/api/v1/team": { data: [member] }, "/api/v1/invites": { data: [] }, "/api/v1/positions": { data: [] }, "/api/v1/branches": { data: [] } });
  vi.stubGlobal("fetch", fetchMock);
  render(<TeamManagement role="admin" tenantId="t1" userId="u1" industryId="education_consultancy" />);
  return fetchMock;
}

describe("TeamManagement pop-ups (EDGEX-200)", () => {
  it("Remove member: Cancel does nothing; Confirm sends DELETE /team once", async () => {
    const fetchMock = setup();
    await expectCancelThenConfirm({ open: () => openConfirmFromRow("Sam Counselor"), fetchMock, urlPart: "/api/v1/team" });
  });

  it("Suspend member: Cancel does nothing; Confirm sends PATCH /team once", async () => {
    const fetchMock = setup();
    const open = async () => {
      await screen.findByText("Sam Counselor");
      fireEvent.click(await screen.findByTitle(/^Suspend/));
    };
    await expectCancelThenConfirm({ open, fetchMock, urlPart: "/api/v1/team", method: "PATCH" });
  });
});
