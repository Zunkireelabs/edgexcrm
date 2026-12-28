// @vitest-environment jsdom
// EDGEX-310: only a Stage derived from the assignee's position is sent as list_auto, never one the user picked.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, waitFor, cleanup, fireEvent, configure } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import type { ComponentProps } from "react";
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
Element.prototype.scrollIntoView = () => {};
Element.prototype.hasPointerCapture = () => false;

const lead = { id: "l-1", tenant_id: "t1", status: "new", first_name: "Sita", last_name: "X", email: null, phone: null, custom_fields: {}, file_urls: {}, tags: [], list_id: "list-new", stage_id: null, assigned_to: null, branch_id: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" } as unknown as Lead;
const props = {
  leads: [lead],
  role: "admin",
  industryId: "education_consultancy",
  teamMembers: [{ user_id: "u1", name: "Ram Counselor", email: "r@x.test", role: "counselor", canEditLeads: true }],
  positionSlugMap: { u1: "counselor" },
  leadLists: [
    { id: "list-new", slug: "new-leads", name: "New Leads", is_staging: true, is_archive: false, sort_order: 0 },
    { id: "list-qualified", slug: "qualified", name: "Qualified", is_staging: false, is_archive: false, sort_order: 10 },
    { id: "list-prospects", slug: "prospects", name: "Prospects", is_staging: false, is_archive: false, sort_order: 20 },
  ],
} as unknown as ComponentProps<typeof LeadsTable>;

let sent: Record<string, unknown>[] = [];
beforeEach(() => {
  sent = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === "/api/v1/leads/bulk") sent.push(JSON.parse(String(init?.body)));
    return { ok: true, json: async () => ({ data: String(input) === "/api/v1/leads/bulk" ? { updated: 1 } : [] }) } as Response;
  }) as never;
});
afterEach(() => cleanup());

const openAssign = async () => {
  fireEvent.click(screen.getByLabelText("Select all"));
  fireEvent.click(await screen.findByRole("button", { name: /^Assign$/ }));
};
/** Opens the nth Radix select of the dialog and picks an option. */
async function pick(nth: number, option: RegExp) {
  fireEvent.keyDown(screen.getAllByRole("combobox", { hidden: false })[nth], { key: "Enter" });
  fireEvent.click(await screen.findByRole("option", { name: option }));
}

const submit = () => fireEvent.click(screen.getAllByRole("button", { name: /^Assign$/ }).at(-1)!);

describe("bulk assign list_auto", () => {
  it("12a. position-derived Stage is flagged", async () => {
    render(<LeadsTable {...props} />);
    await openAssign();
    await pick(0, /Ram Counselor/);
    submit();
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ ids: ["l-1"], assigned_to: "u1", list_id: "list-prospects", list_auto: true });
  });

  it("12b. the Branch/Stage dialog's picked Stage is not", async () => {
    // An admin, so the dialog offers them for any Stage.
    render(<LeadsTable {...props} teamMembers={[{ ...props.teamMembers![0], role: "admin" }]} activeListSlug="new-leads" branches={[{ id: "b1", name: "Birgunj", manager_user_id: null }] as never} memberBranchMap={{ u1: "b1" }} />);
    await openAssign();
    await pick(0, /Birgunj/);
    await pick(1, /Qualified/);
    await pick(2, /Ram Counselor/);
    submit();
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ ids: ["l-1"], assigned_to: "u1", branch_id: "b1", list_id: "list-qualified" });
  });
});
