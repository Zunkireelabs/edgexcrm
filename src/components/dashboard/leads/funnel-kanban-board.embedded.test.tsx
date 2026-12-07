// @vitest-environment jsdom
// EDGEX-216: FunnelKanbanBoard embedded in the Leads page frame — each column is the page's own query + its list.
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, waitFor, cleanup } from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { FunnelKanbanBoard } from "./funnel-kanban-board";
import { isLeadsToolbarV2 } from "@/lib/leads/toolbar-v2";

let urls: URL[] = [];
beforeEach(() => {
  urls = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    urls.push(new URL(String(input), "http://x"));
    return { ok: true, json: async () => ({ data: [], meta: { total: 0 } }) } as Response;
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const LISTS = [{ id: "l1", name: "Pre-qualified", slug: "prequalified", color: "#111" }, { id: "l2", name: "Qualified", slug: "qualified", color: "#222" }];

describe("FunnelKanbanBoard embedded", () => {
  it("fetches page 1 of each list column with the page's search / f / sort, and never sends funnel", async () => {
    const params = new URLSearchParams({ search: "sita", f: "ENC", sort: "first_name", order: "asc" });
    render(<FunnelKanbanBoard lists={LISTS} initialColumns={{}} canEdit userId="u" embedded embeddedParams={params} />);
    await waitFor(() => expect(urls.filter((u) => u.searchParams.get("count") === "1")).toHaveLength(2));
    const cols = urls.filter((u) => u.searchParams.get("count") === "1");
    expect(cols.map((u) => u.searchParams.get("list")).sort()).toEqual(["prequalified", "qualified"]);
    for (const u of cols) {
      expect(u.searchParams.get("search")).toBe("sita");
      expect(u.searchParams.get("f")).toBe("ENC");
      expect(u.searchParams.get("sort")).toBe("first_name");
      expect(u.searchParams.get("pageSize")).toBe("20");
      expect(u.searchParams.has("funnel")).toBe(false);
    }
  });
  it("not embedded: SSR-seeded, no request on mount (unchanged)", async () => {
    render(<FunnelKanbanBoard lists={LISTS} initialColumns={{}} canEdit userId="u" />);
    await new Promise((r) => setTimeout(r, 50));
    expect(urls).toHaveLength(0);
  });
});

describe("isLeadsToolbarV2", () => {
  it("is education + the advanced-filters flag, nothing else", () => {
    vi.stubEnv("NEXT_PUBLIC_ADVANCED_FILTERS", "1");
    expect(isLeadsToolbarV2("education_consultancy")).toBe(true);
    expect(isLeadsToolbarV2("it_agency")).toBe(false);
    expect(isLeadsToolbarV2(null)).toBe(false);
    vi.stubEnv("NEXT_PUBLIC_ADVANCED_FILTERS", "0");
    expect(isLeadsToolbarV2("education_consultancy")).toBe(false);
  });
});
