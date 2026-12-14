import { describe, it, expect, vi } from "vitest";
import {
  APPLICATION_NAV_KEY, MAX_BOARD_NAV_IDS, backPathOf, boardNavContext, boardQueryOf, fetchAdjacentApplicationId,
  listNavContext, readApplicationNav, resolveApplicationNav, withPageParam, writeApplicationNav, type ApplicationNavContext,
} from "./application-nav";
import { applicationDetailHref } from "./applications-url";

function memory() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

const ctx = (o: Partial<ApplicationNavContext> = {}): ApplicationNavContext => ({
  kind: "list", viewLabel: "Applications", href: "/applications?view=list&page=2", query: "tab=mine", page: 2, pageSize: 3, ids: ["d", "e", "f"], total: 8, ...o,
});

describe("storage", () => {
  it("uses its own key, not the lead one", () => {
    expect(APPLICATION_NAV_KEY).toBe("edgex.applicationNav");
    expect(APPLICATION_NAV_KEY).not.toBe("edgex.leadNav");
  });
  it("round-trips a context", () => {
    const s = memory();
    writeApplicationNav(ctx(), s);
    expect(readApplicationNav(s)).toEqual(ctx());
  });
  it("missing, invalid JSON and wrong shapes read as no context", () => {
    const s = memory();
    expect(readApplicationNav(s)).toBeNull();
    s.m.set(APPLICATION_NAV_KEY, "{nope");
    expect(readApplicationNav(s)).toBeNull();
    s.m.set(APPLICATION_NAV_KEY, JSON.stringify({ ...ctx(), ids: [1] }));
    expect(readApplicationNav(s)).toBeNull();
    s.m.set(APPLICATION_NAV_KEY, JSON.stringify({ ...ctx(), href: "https://evil.example/applications" }));
    expect(readApplicationNav(s)).toBeNull();
    s.m.set(APPLICATION_NAV_KEY, JSON.stringify({ ...ctx(), kind: "other" }));
    expect(readApplicationNav(s)).toBeNull();
  });
  it("storage that throws never throws out", () => {
    const boom = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(() => writeApplicationNav(ctx(), boom)).not.toThrow();
    expect(readApplicationNav(boom)).toBeNull();
  });
});

describe("resolveApplicationNav", () => {
  it("null when no context or the id is not in it", () => {
    expect(resolveApplicationNav(null, "d")).toBeNull();
    expect(resolveApplicationNav(ctx(), "zzz")).toBeNull();
  });
  it("middle of a page: neighbours are ids on the page", () => {
    const r = resolveApplicationNav(ctx(), "e")!;
    expect(r).toMatchObject({ position: 5, total: 8, hasPrev: true, hasNext: true, prevId: "d", nextId: "f", viewLabel: "Applications" });
  });
  it("page edge: neighbour is on the adjacent page (id null, hasNext true)", () => {
    expect(resolveApplicationNav(ctx(), "f")).toMatchObject({ position: 6, hasNext: true, nextId: null });
    expect(resolveApplicationNav(ctx(), "d")).toMatchObject({ position: 4, hasPrev: true, prevId: null });
  });
  it("ends of the whole list have no prev / no next", () => {
    expect(resolveApplicationNav(ctx({ page: 1, ids: ["a", "b", "c"], total: 3 }), "a")).toMatchObject({ hasPrev: false, hasNext: true, nextId: "b" });
    expect(resolveApplicationNav(ctx({ page: 1, ids: ["a", "b", "c"], total: 3 }), "c")).toMatchObject({ hasNext: false, nextId: null });
  });
});

describe("contexts", () => {
  it("list page number comes from offset/limit and lands in the href", () => {
    const c = listNavContext({ href: "/applications?view=list", query: "q=x", offset: 50, limit: 25, ids: ["a"], total: 90 });
    expect(c).toMatchObject({ kind: "list", page: 3, pageSize: 25, total: 90, href: "/applications?view=list&page=3" });
    expect(listNavContext({ href: "/applications?view=list&page=4", query: "", offset: 0, limit: 25, ids: [], total: 0 }).href).toBe("/applications?view=list");
  });
  it("board: stage order, then each column's order; hidden/unknown stages skipped; deduped", () => {
    const c = boardNavContext({
      href: "/applications?pipeline=p1", query: "", stageIds: ["s1", "s2", "s3"],
      cardsByStage: { s1: [{ id: "a" }, { id: "b" }], s2: [{ id: "b" }, { id: "c" }], s9: [{ id: "hidden" }] },
    });
    expect(c.ids).toEqual(["a", "b", "c"]);
    expect(c).toMatchObject({ kind: "board", total: 3, page: 1, pageSize: 3 });
    expect(resolveApplicationNav(c, "a")).toMatchObject({ position: 1, hasPrev: false, nextId: "b" });
    expect(resolveApplicationNav(c, "c")).toMatchObject({ position: 3, hasNext: false });
  });
  it("board ids are capped", () => {
    const cards = Array.from({ length: MAX_BOARD_NAV_IDS + 40 }, (_, i) => ({ id: `id${i}` }));
    const c = boardNavContext({ href: "/applications", query: "", stageIds: ["s"], cardsByStage: { s: cards } });
    expect(c.ids).toHaveLength(MAX_BOARD_NAV_IDS);
    expect(c.total).toBe(MAX_BOARD_NAV_IDS);
  });
  it("both views are labelled \"Uni applications\" (EDGEX-251)", () => {
    expect(listNavContext({ href: "/applications?view=list", query: "", offset: 0, limit: 25, ids: ["a"], total: 1 }).viewLabel).toBe("Uni applications");
    expect(boardNavContext({ href: "/applications", query: "", stageIds: [], cardsByStage: {} }).viewLabel).toBe("Uni applications");
  });
  it("a context stored before the rename (viewLabel \"Applications\") still reads and resolves", () => {
    const old = ctx({ viewLabel: "Applications" });
    const s = memory();
    s.m.set(APPLICATION_NAV_KEY, JSON.stringify(old));
    expect(readApplicationNav(s)).toEqual(old);
    expect(resolveApplicationNav(old, "e")).toMatchObject({ viewLabel: "Applications" });
  });
  it("an empty board still builds a valid context", () => {
    const c = boardNavContext({ href: "/applications", query: "", stageIds: [], cardsByStage: {} });
    expect(c.pageSize).toBe(1);
  });
});

describe("hrefs", () => {
  it("backPathOf / boardQueryOf round-trip applicationDetailHref's back param", () => {
    const href = applicationDetailHref("a1", "view=list&page=2&tab=mine");
    const back = backPathOf(href);
    expect(back).toBe("/applications?tab=mine&view=list&page=2");
    expect(applicationDetailHref("a2", boardQueryOf(back))).toBe(applicationDetailHref("a2", "view=list&page=2&tab=mine"));
    expect(backPathOf("/applications/a1")).toBe("/applications");
    expect(boardQueryOf("/applications")).toBe("");
  });
  it("withPageParam only touches list hrefs", () => {
    expect(withPageParam("/applications?pipeline=p1", 3)).toBe("/applications?pipeline=p1");
    expect(withPageParam("/applications?view=list&page=3", 1)).toBe("/applications?view=list");
  });
});

describe("fetchAdjacentApplicationId", () => {
  const ok = (cards: string[], total = 8) => vi.fn(async () => ({ ok: true, json: async () => ({ data: { cards: cards.map((id) => ({ id })), total } }) }) as unknown as Response);
  it("next: first id of the next page, with the view's own query, offset and limit", async () => {
    const f = ok(["g", "h"]);
    const r = await fetchAdjacentApplicationId(ctx(), "next", f);
    expect(r?.id).toBe("g");
    expect(r?.ctx).toMatchObject({ page: 3, ids: ["g", "h"], href: "/applications?view=list&page=3" });
    const url = (f.mock.calls[0] as unknown as [string])[0];
    expect(url).toContain("/api/v1/applications/board-page?");
    expect(url).toContain("tab=mine");
    expect(url).toContain("offset=6");
    expect(url).toContain("limit=3");
  });
  it("prev: last id of the previous page", async () => {
    const r = await fetchAdjacentApplicationId(ctx(), "prev", ok(["a", "b", "c"]));
    expect(r?.id).toBe("c");
    expect(r?.ctx.page).toBe(1);
  });
  it("null before page 1, for the board kind, on an empty page, a bad response or a throw", async () => {
    expect(await fetchAdjacentApplicationId(ctx({ page: 1 }), "prev", ok(["x"]))).toBeNull();
    expect(await fetchAdjacentApplicationId(ctx({ kind: "board" }), "next", ok(["x"]))).toBeNull();
    expect(await fetchAdjacentApplicationId(ctx(), "next", ok([]))).toBeNull();
    expect(await fetchAdjacentApplicationId(ctx(), "next", vi.fn(async () => ({ ok: false }) as Response))).toBeNull();
    expect(await fetchAdjacentApplicationId(ctx(), "next", vi.fn(async () => { throw new Error("x"); }))).toBeNull();
  });
});
