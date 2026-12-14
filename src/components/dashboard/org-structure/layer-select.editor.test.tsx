// @vitest-environment jsdom
// EDGEX-236 Phase 2: the "Move to layer" native <select> became the shared Select. "Unassigned" used to be
// value "" (sent as layer_id: null); Radix can't hold "", so it travels as a sentinel and is mapped back.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { OrgStructureEditor } from "./org-structure-editor";
import { makeFetch } from "@/components/ui/confirm-test-utils";

vi.mock("@/components/ui/select", async () => await import("@/industries/_shared/features/outreach/ui/test-select-mock"));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }), usePathname: () => "/x", useSearchParams: () => new URLSearchParams() }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const pos = (id: string, layer_id: string | null) => ({ id, tenant_id: "t", name: "Counselor", slug: id, base_tier: "member", is_system: false, layer_id, permissions: {}, created_at: "", updated_at: "", member_count: 0, members: [] });
const layer = (id: string, positions: unknown[]) => ({ id, tenant_id: "t", name: `Layer ${id}`, description: null, sort_order: 0, created_at: "", updated_at: "", positions });

describe("Move to layer select", () => {
  it("choosing Unassigned sends layer_id null (the sentinel never reaches the API)", async () => {
    const fetchMock = makeFetch([]);
    vi.stubGlobal("fetch", fetchMock);
    render(<OrgStructureEditor layers={[layer("l1", [pos("p1", "l1")]), layer("l2", [])] as never} isAdmin onRefetch={vi.fn()} unassignedMembers={[]} />);
    const select = (await screen.findByLabelText("Move to layer")) as HTMLSelectElement;
    expect(select.value).toBe("l1");
    fireEvent.change(select, { target: { value: "__none__" } });
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const body = JSON.parse((fetchMock.mock.calls.at(-1)![1] as { body: string }).body);
    expect(body).toEqual({ layer_id: null });
  });
});
