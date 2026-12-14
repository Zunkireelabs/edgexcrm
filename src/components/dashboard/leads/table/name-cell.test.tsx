// @vitest-environment jsdom
//
// EDGEX-226: the red unread dot on the Name cell avatar sits 2px above the 20px avatar with a 2px ring. The cell's
// overflow-hidden clip box is only as tall as its content, so the Name cell's flex wrapper needs vertical padding
// (py-1) or the top of the dot is cut off.
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import type { Lead } from "@/types/database";
import type { LeadColumnCtx } from "../columns-registry";
import { v2For } from "./v2-columns";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }) }));
afterEach(cleanup);

const lead = { id: "lead-1", first_name: "Sita", last_name: "Sharma", phone: null, email: "sita@example.com" } as unknown as Lead;
const ctx = (unread: boolean) =>
  ({
    memberMap: {}, formMap: {}, entityMap: {}, branchMap: {}, memberBranchMap: {}, stages: [], industryId: "education_consultancy",
    selectedIds: new Set<string>(), unreadLeadIds: new Set<string>(unread ? ["lead-1"] : []),
    onToggleSelect: vi.fn(), onPreviewToggle: vi.fn(), onTagUpdate: vi.fn(), onTypeUpdate: vi.fn(),
  }) as unknown as LeadColumnCtx;

describe("Leads table Name cell unread dot (EDGEX-226)", () => {
  it("an unread lead shows the dot, and the cell wrapper has vertical room so the dot is not clipped", () => {
    render(<>{v2For("name").cell!(lead, ctx(true))}</>);
    const dot = screen.getByRole("img", { name: "Unread notification" });
    expect(dot.className).toContain("-top-0.5");
    const wrapper = dot.closest("[data-name-cell]") as HTMLElement;
    expect(wrapper).not.toBeNull();
    expect(wrapper.className.split(/\s+/)).toContain("py-1");
  });

  it("a read lead shows no dot", () => {
    render(<>{v2For("name").cell!(lead, ctx(false))}</>);
    expect(screen.queryByRole("img", { name: "Unread notification" })).toBeNull();
    expect(screen.getByText("Sita Sharma")).toBeInTheDocument();
  });
});
