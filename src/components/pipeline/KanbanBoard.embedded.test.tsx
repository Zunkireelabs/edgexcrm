// @vitest-environment jsdom
// EDGEX-216: KanbanBoard `embedded` mode (the Leads page's Board view) — builds every column request from the
// page's own query, hides its own toolbar, and leaves the non-embedded board exactly as it was. fetch is mocked.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import type { PipelineStage } from "@/types/database";

vi.mock("@/components/dashboard/add-lead-sheet", () => ({ AddLeadSheet: () => <div data-testid="add-lead-sheet" /> }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }), usePathname: () => "/leads", useSearchParams: () => new URLSearchParams() }));

import { KanbanBoard } from "./KanbanBoard";

const stage = (id: string, slug: string, name: string): PipelineStage =>
  ({ id, slug, name, tenant_id: "t", pipeline_id: "p", position: 0, color: "#3b82f6", is_default: false, is_terminal: false, terminal_type: null, created_at: "", updated_at: "" }) as PipelineStage;
const STAGES = [stage("s1", "new", "New"), stage("s2", "docs", "Docs")];
const card = (id: string) => ({ id, first_name: id, last_name: "X", status: "new", stage_id: "s1", created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z" });

let urls: URL[] = [];
beforeEach(() => {
  urls = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://x");
    urls.push(url);
    const status = url.searchParams.get("status");
    const data = status === "new" ? [card("a"), card("b")] : [];
    return { ok: true, json: async () => ({ data, meta: { total: status === "new" ? 2 : 0 } }) } as Response;
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const base = { mode: "list" as const, stages: STAGES, listSlug: "applications", role: "admin" as const, userId: "u", tenantId: "t", canEditLeads: true };

describe("KanbanBoard embedded", () => {
  it("hides its own toolbar and Add lead, and fetches page 1 of every column from the page's query on mount", async () => {
    const params = new URLSearchParams({ search: "sita", f: "ENCODED", sort: "first_name", order: "asc" });
    render(<KanbanBoard {...base} initialColumns={{}} embedded embeddedParams={params} />);
    await waitFor(() => expect(urls.length).toBeGreaterThanOrEqual(2));
    expect(screen.queryByPlaceholderText("Search leads...")).toBeNull();
    expect(screen.queryByText(/Loaded/)).toBeNull();
    expect(screen.queryByTestId("add-lead-sheet")).toBeNull();
    const cols = urls.filter((u) => u.searchParams.get("count") === "1");
    expect(cols.map((u) => u.searchParams.get("status")).sort()).toEqual(["docs", "new"]);
    for (const u of cols) {
      expect(u.pathname).toBe("/api/v1/leads");
      expect(u.searchParams.get("search")).toBe("sita");
      expect(u.searchParams.get("f")).toBe("ENCODED");
      expect(u.searchParams.get("sort")).toBe("first_name");
      expect(u.searchParams.get("order")).toBe("asc");
      expect(u.searchParams.get("list")).toBe("applications");
      expect(u.searchParams.get("page")).toBe("1");
      expect(u.searchParams.get("pageSize")).toBe("20");
    }
    // No facet request (the page's toolbar owns the facets).
    expect(urls.some((u) => u.searchParams.has("facets"))).toBe(false);
    // The count and cards land in the column.
    await waitFor(() => expect(screen.getByText("a X")).toBeInTheDocument());
  });

  it("refetches every column when the page's query changes", async () => {
    const { rerender } = render(<KanbanBoard {...base} initialColumns={{}} embedded embeddedParams={new URLSearchParams({ search: "a" })} />);
    await waitFor(() => expect(urls.filter((u) => u.searchParams.get("count") === "1")).toHaveLength(2));
    rerender(<KanbanBoard {...base} initialColumns={{}} embedded embeddedParams={new URLSearchParams({ search: "ab" })} />);
    await waitFor(() => expect(urls.filter((u) => u.searchParams.get("count") === "1")).toHaveLength(4));
    expect(urls.filter((u) => u.searchParams.get("search") === "ab")).toHaveLength(2);
  });

  it("an unchanged query does not refetch on re-render", async () => {
    const { rerender } = render(<KanbanBoard {...base} initialColumns={{}} embedded embeddedParams={new URLSearchParams({ search: "a" })} />);
    await waitFor(() => expect(urls.filter((u) => u.searchParams.get("count") === "1")).toHaveLength(2));
    rerender(<KanbanBoard {...base} initialColumns={{}} embedded embeddedParams={new URLSearchParams({ search: "a" })} />);
    await new Promise((r) => setTimeout(r, 50));
    expect(urls.filter((u) => u.searchParams.get("count") === "1")).toHaveLength(2);
  });
});

describe("KanbanBoard NOT embedded (unchanged)", () => {
  it("keeps its toolbar and Add lead, and does not fetch columns on mount (SSR-seeded)", async () => {
    render(<KanbanBoard {...base} initialColumns={{ s1: { cards: [card("a") as never], total: 1 } }} />);
    await waitFor(() => expect(screen.getByPlaceholderText("Search leads...")).toBeInTheDocument());
    expect(screen.getByText(/Loaded/)).toBeInTheDocument();
    expect(screen.getByTestId("add-lead-sheet")).toBeInTheDocument();
    // Only the facets request fires on mount; no per-column page-1 request.
    expect(urls.filter((u) => u.searchParams.get("count") === "1")).toHaveLength(0);
    expect(urls.some((u) => u.searchParams.has("facets"))).toBe(true);
  });
});
