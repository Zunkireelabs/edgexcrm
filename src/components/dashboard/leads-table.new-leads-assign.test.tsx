// @vitest-environment jsdom
// EDGEX-281: New Leads is a stage of All leads (viewMode normal, ?list=new-leads), but assigning from it is still the one-step
// dialog (Branch + Stage + person), as on the old Organize page. From any other stage it is not. fetch is mocked; no DB.
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, configure } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import type { Lead } from "@/types/database";
import { LeadsTable } from "./leads-table";

configure({ asyncUtilTimeout: 20000 });
vi.setConfig({ testTimeout: 60000 });

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/leads",
  useSearchParams: () => new URLSearchParams(),
}));

class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;

const lead = (i: number) => ({
  id: `l-${i}`, tenant_id: "t1", pipeline_id: "p1", status: "new", first_name: `Lead${i}`, last_name: "X", email: `e${i}@x.test`,
  custom_fields: {}, file_urls: {}, tags: [], lead_type: "student", display_id: `LOC-${i}`, list_id: "L-new",
  created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
}) as unknown as Lead;

const branches = [{ id: "b1", name: "Kathmandu" }] as never;
const leadLists = [{ id: "L-q", name: "Qualified", slug: "qualified", is_staging: false, is_archive: false, sort_order: 1, access: { mode: "all" } }] as never;
const common = {
  leads: [lead(1), lead(2)], role: "admin" as const, industryId: "education_consultancy", branches, maxBranches: 2, leadLists,
  tenantId: "t1", currentUserId: "u1",
  teamMembers: [{ user_id: "u2", email: "a@x.test", name: "Ann", role: "staff", canEditLeads: true }] as never,
};

afterEach(() => cleanup());
global.fetch = (async () => ({ ok: true, json: async () => ({ data: [] }) })) as never;

async function clickAssign() {
  fireEvent.click(screen.getByLabelText("Select all"));
  fireEvent.click(await screen.findByRole("button", { name: /^Assign$/ }));
}

describe("EDGEX-281 one-step assigning from the New Leads stage", () => {
  it("Assign from ?list=new-leads opens the Branch + Stage + person dialog", async () => {
    render(<LeadsTable {...common} activeListSlug="new-leads" />);
    await clickAssign();
    expect(await screen.findByText("Branch (required)")).toBeInTheDocument();
  });

  it("Assign from Qualified does not", async () => {
    render(<LeadsTable {...common} activeListSlug="qualified" />);
    await clickAssign();
    expect(screen.queryByText("Branch (required)")).not.toBeInTheDocument();
  });

  it("another industry's new-leads slug does not either", async () => {
    render(<LeadsTable {...common} industryId="it_agency" activeListSlug="new-leads" />);
    await clickAssign();
    expect(screen.queryByText("Branch (required)")).not.toBeInTheDocument();
  });
});
