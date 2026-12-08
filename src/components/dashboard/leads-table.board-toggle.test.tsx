// @vitest-environment jsdom
// EDGEX-216: the Leads page's Board | List toggle (v2 toolbar). The frame (title, tabs, search, filters) stays
// mounted, only the body swaps; the board's column requests carry the page's own search; non-v2 is untouched.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, waitFor, cleanup, fireEvent, configure } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import type { Lead, PipelineStage, PipelineWithCounts } from "@/types/database";
import type { LeadsBoardConfig } from "./leads/board-config";

configure({ asyncUtilTimeout: 20000 });
vi.setConfig({ testTimeout: 60000 });

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/leads",
  useSearchParams: () => new URLSearchParams(),
}));
// Run the lazily-loaded board synchronously in the test.
vi.mock("next/dynamic", async () => {
  const React = await import("react");
  return {
    default: (loader: () => Promise<React.ComponentType<any>>) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      const Lazy = React.lazy(async () => ({ default: await loader() }));
      return (p: object) => <React.Suspense fallback={null}><Lazy {...(p as object)} /></React.Suspense>;
    },
  };
});
vi.mock("@/components/dashboard/add-lead-sheet", () => ({ AddLeadSheet: () => null }));

import { LeadsTable } from "./leads-table";

class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;

function mk(i: number): Lead {
  return {
    id: `l-${i}`, tenant_id: "t1", pipeline_id: "p1", status: "new", first_name: `Lead${i}`, last_name: "X", email: `e${i}@x.test`,
    phone: null, city: null, country: null, custom_fields: {}, file_urls: {}, stage_id: "s1", assigned_to: null, tags: [],
    lead_type: "student", display_id: `LOC-${i}`, deleted_at: null, created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z",
  } as unknown as Lead;
}
const stage = (id: string, slug: string, name: string): PipelineStage =>
  ({ id, slug, name, tenant_id: "t1", pipeline_id: "p1", position: 0, color: "#3b82f6", is_default: false, is_terminal: false, terminal_type: null, created_at: "", updated_at: "" }) as PipelineStage;
const STAGES = [stage("s1", "new", "New"), stage("s2", "docs", "Docs")];
const BOARD: LeadsBoardConfig = {
  kind: "list",
  listSlug: "applications",
  pipeline: { id: "p1", stage_count: 2, lead_count: 0 } as PipelineWithCounts,
  stages: STAGES,
  restrictToSelf: false,
};

let gets: URL[] = [];
beforeEach(() => {
  gets = [];
  vi.stubEnv("NEXT_PUBLIC_ADVANCED_FILTERS", "1");
  window.history.replaceState(null, "", "/leads?list=applications");
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://x");
    if (url.pathname === "/api/v1/leads") {
      gets.push(url);
      const body: { data: unknown[]; meta?: { total: number } } = { data: url.searchParams.get("status") === "new" ? [mk(1), mk(2)] : [mk(3)] };
      if (url.searchParams.get("count") === "1") body.meta = { total: 3 };
      return { ok: true, json: async () => body } as Response;
    }
    return { ok: true, json: async () => ({ data: [] }) } as Response;
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const base = {
  leads: [mk(1), mk(2), mk(3)], initialTotal: 3, serverPaginated: true, role: "admin" as const, industryId: "education_consultancy",
  tenantId: "t1", currentUserId: "u1", activeListSlug: "applications", hasListPipeline: true, leadLists: [], canEditLeads: true, canExport: true,
};

describe("Leads Board | List toggle", () => {
  it("v2 + boardConfig: shows the toggle, the board body replaces the grid, and the frame stays", async () => {
    render(<LeadsTable {...base} boardConfig={BOARD} initialView="board" pageHeading="Applications" />);
    expect(await screen.findByTestId("leads-board-body")).toBeInTheDocument();
    expect(screen.getByTestId("view-board")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("leads-toolbar-v2")).toBeInTheDocument(); // title / tabs / search / filters
    expect(screen.getByTestId("leads-search")).toBeInTheDocument();
    expect(screen.queryByText("Kanban view")).toBeNull();
  });

  it("toggling to List swaps only the body, keeps the frame, and rewrites ?view= without a reload", async () => {
    window.history.replaceState(null, "", "/leads?list=applications&view=kanban&q=x");
    render(<LeadsTable {...base} boardConfig={BOARD} initialView="board" pageHeading="Applications" />);
    await screen.findByTestId("leads-board-body");
    fireEvent.click(screen.getByTestId("view-list"));
    await waitFor(() => expect(screen.queryByTestId("leads-board-body")).toBeNull());
    expect(screen.getByTestId("leads-toolbar-v2")).toBeInTheDocument();
    const sp = new URL(window.location.href).searchParams;
    expect(sp.has("view")).toBe(false); // list is the default: no param
    expect(sp.get("list")).toBe("applications");
    expect(sp.get("q")).toBe("x");
    fireEvent.click(screen.getByTestId("view-board"));
    await screen.findByTestId("leads-board-body");
    expect(new URL(window.location.href).searchParams.get("view")).toBe("board"); // legacy alias replaced
  });

  it("the page's search reaches every board column request", async () => {
    render(<LeadsTable {...base} boardConfig={BOARD} initialView="board" pageHeading="Applications" />);
    await screen.findByTestId("leads-board-body");
    await waitFor(() => expect(gets.filter((u) => u.searchParams.get("status")).length).toBeGreaterThanOrEqual(2));
    fireEvent.change(screen.getByTestId("leads-search"), { target: { value: "sita" } });
    await waitFor(() => {
      const cols = gets.filter((u) => u.searchParams.get("status") && u.searchParams.get("search") === "sita");
      expect(cols.map((u) => u.searchParams.get("status")).sort()).toEqual(["docs", "new"]);
    });
    const col = gets.filter((u) => u.searchParams.get("status") && u.searchParams.get("search") === "sita")[0];
    expect(col.searchParams.get("list")).toBe("applications");
    expect(col.searchParams.get("pageSize")).toBe("20");
    expect(col.searchParams.has("funnel")).toBe(false);
  });

  it("Manage statuses is in the toolbar for an admin in board view, and not for a non-admin", async () => {
    const { unmount } = render(<LeadsTable {...base} boardConfig={BOARD} initialView="board" pageHeading="Applications" />);
    expect(await screen.findByTestId("manage-statuses")).toBeInTheDocument();
    expect(screen.getByTestId("view-settings-trigger")).toBeDisabled();
    unmount();
    render(<LeadsTable {...base} role="viewer" boardConfig={BOARD} initialView="board" pageHeading="Applications" />);
    await screen.findByTestId("leads-board-body");
    expect(screen.queryByTestId("manage-statuses")).toBeNull();
  });

  it("board view: greyed-out View settings explains itself with a 'List view only' tooltip", async () => {
    render(<LeadsTable {...base} boardConfig={BOARD} initialView="board" pageHeading="Applications" />);
    await screen.findByTestId("leads-board-body");
    expect(screen.getByTestId("view-settings-trigger")).toBeDisabled();
    const hint = screen.getByTestId("view-settings-disabled-hint");
    fireEvent.focus(hint);
    expect((await screen.findAllByText("List view only")).length).toBeGreaterThan(0);
  });

  it("list view: no board, View settings enabled, no Manage statuses", async () => {
    render(<LeadsTable {...base} boardConfig={BOARD} initialView="list" pageHeading="Applications" />);
    expect(await screen.findByTestId("view-list")).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByTestId("leads-board-body")).toBeNull();
    expect(screen.queryByTestId("manage-statuses")).toBeNull();
    expect(screen.getByTestId("view-settings-trigger")).not.toBeDisabled();
  });

  it("no boardConfig: no toggle and no old Kanban link on the v2 toolbar", async () => {
    render(<LeadsTable {...base} initialView="board" pageHeading="Applications" />);
    await screen.findByTestId("leads-toolbar-v2");
    expect(screen.queryByTestId("view-board")).toBeNull();
    expect(screen.queryByTestId("leads-board-body")).toBeNull();
  });

  it("a non-education tenant is unchanged: legacy toolbar, no toggle, old Kanban link still there", async () => {
    render(<LeadsTable {...base} industryId="it_agency" boardConfig={undefined} pageHeading="Sales" />);
    expect(screen.queryByTestId("leads-toolbar-v2")).toBeNull();
    expect(screen.queryByTestId("view-board")).toBeNull();
    expect(await screen.findByText("Kanban view")).toBeInTheDocument();
  });
});
