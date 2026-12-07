// EDGEX-216: leads/page — on the v2 toolbar path a board request is the SAME LeadsTable with its Board view on;
// every other path keeps the old separate Kanban pages. Everything the page loads is mocked; no DB.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { ReactElement } from "react";

const state = vi.hoisted(() => ({ industry: "education_consultancy" as string }));

vi.mock("next/navigation", () => ({ redirect: (u: string) => { throw new Error(`REDIRECT:${u}`); }, notFound: () => { throw new Error("NOTFOUND"); } }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/supabase/server", () => ({
  createServiceClient: async () => {
    const chain: unknown = new Proxy(() => chain, {
      get: (_t, prop) => (prop === "then" ? (res: (v: unknown) => void) => res({ data: null, error: null }) : () => chain),
      apply: () => chain,
    });
    return { from: () => chain };
  },
}));
const LISTS = [
  { id: "l1", slug: "applications", name: "Applications", pipeline_id: "p1", is_staging: false, is_archive: false, is_intake: false, sort_order: 1, access: { mode: "all" }, color: "#000" },
  { id: "l2", slug: "prequalified", name: "Pre-qualified", pipeline_id: null, is_staging: false, is_archive: false, is_intake: false, sort_order: 0, access: { mode: "all" }, color: "#000" },
];
const STAGES = [{ id: "s1", slug: "new", name: "New" }, { id: "s2", slug: "docs", name: "Docs" }];
vi.mock("@/lib/supabase/queries", () => ({
  getCurrentUserTenant: async () => ({
    tenant: { id: "t1", industry_id: state.industry }, userId: "u1", role: "admin", branchId: null, positionSlug: null, positionId: null,
    permissions: { leadScope: "all", canEditLeads: true, canExport: true, baseTier: "admin", nav: null, pipelineAccess: "all", listAccess: "all" },
    entitlements: { maxBranches: 1 },
  }),
  getLeadsPage: vi.fn(async () => ({ leads: [], total: 0 })),
  getLeadListsByTenant: async () => LISTS,
  getTeamMembers: async () => [],
  getPipelineStages: async () => [],
  getFormConfigsForTenant: async () => [],
  getBranches: async () => [],
  getListPipeline: async (id: string) => (id === "l1" ? { pipeline: { id: "p1", name: "App" }, stages: STAGES } : null),
  getOpenTaskLeadIds: async () => new Set(),
  getChecklistCounts: async () => ({}),
  getTaskCounts: async () => ({}),
}));
vi.mock("@/lib/leads/collaborators", () => ({ getLeadCollaboratorsMapForLeads: async () => ({}) }));
vi.mock("@/lib/leads/aggregates", () => ({
  getLeadAggregates: vi.fn(async () => ({ total: 0, list: {}, listStatusCounts: {} })),
  listStatusKey: (a: string, b: string) => `${a}:${b}`,
}));
vi.mock("@/lib/api/permissions", async (orig) => ({
  ...(await orig<typeof import("@/lib/api/permissions")>()),
  canSeeNav: () => true,
  canAccessList: () => true,
}));
vi.mock("@/lib/leads/assignable", () => ({ filterAssignableMembersByChain: () => [] }));
vi.mock("@/components/dashboard/leads-table", () => ({ LeadsTable: () => null }));
vi.mock("@/components/dashboard/leads/list-kanban-view", () => ({ ListKanbanView: () => null }));
vi.mock("@/components/dashboard/leads/funnel-kanban-board", () => ({ FunnelKanbanBoard: () => null }));

import LeadsPage from "./page";
import { LeadsTable } from "@/components/dashboard/leads-table";
import { ListKanbanView } from "@/components/dashboard/leads/list-kanban-view";

async function render(search: { list?: string; view?: string }) {
  const root = (await LeadsPage({ searchParams: Promise.resolve(search) })) as ReactElement<{ children: ReactElement | ReactElement[] }>;
  const kids = ([] as ReactElement[]).concat(root.props.children).filter(Boolean);
  const el = kids.find((k) => k.type === LeadsTable || k.type === ListKanbanView) as ReactElement<Record<string, unknown>> | undefined;
  return { type: el?.type, props: (el?.props ?? {}) as Record<string, unknown> };
}

beforeEach(() => { state.industry = "education_consultancy"; vi.stubEnv("NEXT_PUBLIC_ADVANCED_FILTERS", "1"); });
afterEach(() => vi.unstubAllEnvs());

describe("leads/page board vs list", () => {
  it("v2 + ?view=board on a list with a pipeline -> LeadsTable, initialView board, with the board's columns", async () => {
    const r = await render({ list: "applications", view: "board" });
    expect(r.type).toBe(LeadsTable);
    expect(r.props.initialView).toBe("board");
    const cfg = r.props.boardConfig as { kind: string; listSlug: string; stages: { slug: string }[]; pipeline: { id: string; stage_count: number } };
    expect(cfg.kind).toBe("list");
    expect(cfg.listSlug).toBe("applications");
    expect(cfg.stages.map((s) => s.slug)).toEqual(["new", "docs"]);
    expect(cfg.pipeline.stage_count).toBe(2);
  });
  it("v2 + legacy ?view=kanban is the same as board (old bookmarks keep working)", async () => {
    const r = await render({ list: "applications", view: "kanban" });
    expect(r.type).toBe(LeadsTable);
    expect(r.props.initialView).toBe("board");
  });
  it("v2 + list view (or no view) -> LeadsTable, initialView list, boardConfig still offered for the toggle", async () => {
    for (const view of [undefined, "list"]) {
      const r = await render({ list: "applications", view });
      expect(r.type).toBe(LeadsTable);
      expect(r.props.initialView).toBe("list");
      expect(r.props.boardConfig).toBeTruthy();
    }
  });
  it("v2 + a list WITHOUT a pipeline: no boardConfig, and ?view=board still lands on the list", async () => {
    const r = await render({ list: "prequalified", view: "board" });
    expect(r.type).toBe(LeadsTable);
    expect(r.props.boardConfig).toBeUndefined();
    expect(r.props.initialView).toBe("list");
  });
  it("NOT v2 (flag off): ?view=kanban still renders the old ListKanbanView page, and LeadsTable gets no board props", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADVANCED_FILTERS", "0");
    const kanban = await render({ list: "applications", view: "kanban" });
    expect(kanban.type).toBe(ListKanbanView);
    const list = await render({ list: "applications" });
    expect(list.type).toBe(LeadsTable);
    expect(list.props.boardConfig).toBeUndefined();
  });
  it("NOT v2 (another industry): ?view=kanban still renders the old ListKanbanView page", async () => {
    state.industry = "it_agency";
    const kanban = await render({ list: "applications", view: "kanban" });
    expect(kanban.type).toBe(ListKanbanView);
    const list = await render({ list: "applications" });
    expect(list.props.boardConfig).toBeUndefined();
  });
});
