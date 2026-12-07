// @vitest-environment jsdom
import { afterEach, describe, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { OrgStructureEditor } from "./org-structure-editor";
import { expectCancelThenConfirm, makeFetch } from "@/components/ui/confirm-test-utils";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }), usePathname: () => "/x", useSearchParams: () => new URLSearchParams() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("OrgStructureEditor remove-member pop-up (EDGEX-200)", () => {
  it("Cancel does nothing; Confirm sends DELETE /team once", async () => {
    const member = { user_id: "u2", name: "Sam Counselor", email: "sam@x.com", role: "counselor" };
    const position = { id: "p1", tenant_id: "t", name: "Counselor", slug: "counselor", base_tier: "member", is_system: false, layer_id: "l1", permissions: {}, created_at: "", updated_at: "", member_count: 1, members: [member] };
    const layer = { id: "l1", tenant_id: "t", name: "Team", description: null, sort_order: 0, created_at: "", updated_at: "", positions: [position] };
    const fetchMock = makeFetch([]);
    vi.stubGlobal("fetch", fetchMock);
    render(<OrgStructureEditor layers={[layer] as never} isAdmin onRefetch={vi.fn()} unassignedMembers={[]} />);
    const open = async () => { if (!screen.queryByText("Sam Counselor")) fireEvent.click(await screen.findByTitle("Expand")); fireEvent.click(await screen.findByTitle("Remove from team")); };
    await expectCancelThenConfirm({ open, fetchMock, urlPart: "/api/v1/team" });
  });
});
