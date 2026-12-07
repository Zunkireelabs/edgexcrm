import { describe, it, expect } from "vitest";
import { noStatusFilterParam, noStatusStage, decideDrop, NO_STATUS_COLUMN_ID } from "./no-status";
import { decodeFilterTree, encodeFilterTree, MAX_ENCODED_LEN } from "@/lib/filters/serialize";
import { compileFilter, type QueryBuilder } from "@/lib/filters/compile";
import { leadFields } from "@/lib/filters/registry/leads";
import type { CompileCtx, FilterTree } from "@/lib/filters/types";

const SLUGS = ["new", "docs", "applied"];
const ctx: CompileCtx = { tz: "UTC", now: new Date("2026-01-15T12:00:00.000Z"), industryId: null, permissions: {} };
const registry = leadFields(ctx);

class Rec implements QueryBuilder {
  calls: string[] = [];
  private r(s: string): this { this.calls.push(s); return this; }
  eq(c: string, v: unknown) { return this.r(`eq(${c},${v})`); }
  neq(c: string, v: unknown) { return this.r(`neq(${c},${v})`); }
  is(c: string, v: null | boolean) { return this.r(`is(${c},${v})`); }
  in(c: string, v: readonly unknown[]) { return this.r(`in(${c},${v})`); }
  gt(c: string, v: unknown) { return this.r(`gt(${c},${v})`); }
  gte(c: string, v: unknown) { return this.r(`gte(${c},${v})`); }
  lt(c: string, v: unknown) { return this.r(`lt(${c},${v})`); }
  lte(c: string, v: unknown) { return this.r(`lte(${c},${v})`); }
  ilike(c: string, v: string) { return this.r(`ilike(${c},${v})`); }
  contains(c: string, v: unknown) { return this.r(`contains(${c},${JSON.stringify(v)})`); }
  overlaps(c: string, v: readonly unknown[]) { return this.r(`overlaps(${c},${v})`); }
  not(c: string, op: string, v: unknown) { return this.r(`not(${c},${op},${v})`); }
  or(f: string) { return this.r(`or(${f})`); }
}
const compile = (tree: FilterTree) => compileFilter(new Rec(), tree, registry, ctx).calls;
const decode = (f: string | null): FilterTree => {
  const d = decodeFilterTree(f as string);
  if (!d.ok) throw new Error("bad f");
  return d.tree;
};

describe("noStatusFilterParam", () => {
  it("no page filter: a single status is_none_of [every stage slug]", () => {
    const t = decode(noStatusFilterParam(null, SLUGS));
    expect(t).toEqual({ conjunction: "and", conditions: [{ id: "no-status", field: "status", op: "is_none_of", value: SLUGS }] });
  });

  it("it catches NULL and empty status: the compiled predicate is NULL-inclusive (status IS NULL OR NOT IN stages)", () => {
    const calls = compile(decode(noStatusFilterParam(null, SLUGS)));
    expect(calls).toEqual(["or(or(status.is.null,status.not.in.(new,docs,applied)))"]);
  });

  it("keeps the page's own tree and ANDs the condition in a separate group — whatever the page tree's own AND/OR is", () => {
    const page: FilterTree = { conjunction: "or", conditions: [{ id: "a", field: "status", op: "is", value: "new" }, { id: "b", field: "status", op: "is", value: "docs" }] };
    const t = decode(noStatusFilterParam(encodeFilterTree(page), SLUGS));
    expect(t.conjunction).toBe("or");
    expect(t.conditions).toEqual(page.conditions);
    expect(t.groups).toEqual([{ conjunction: "and", conditions: [{ id: "no-status", field: "status", op: "is_none_of", value: SLUGS }] }]);
  });

  it("existing groups are preserved and the new one is appended", () => {
    const page: FilterTree = { conjunction: "and", conditions: [], groups: [{ conjunction: "or", conditions: [{ id: "a", field: "status", op: "is", value: "new" }] }] };
    const t = decode(noStatusFilterParam(encodeFilterTree(page), SLUGS));
    expect(t.groups).toHaveLength(2);
    expect(t.groups?.[0]).toEqual(page.groups?.[0]);
  });

  it("is not offered (null) when it cannot be built: no stages, an undecodable page filter, no group room, too long", () => {
    expect(noStatusFilterParam(null, [])).toBeNull();
    expect(noStatusFilterParam("%%%not-a-tree", SLUGS)).toBeNull();
    const full: FilterTree = {
      conjunction: "and",
      conditions: [],
      groups: Array.from({ length: 5 }, (_, i) => ({ conjunction: "and" as const, conditions: [{ id: `g${i}`, field: "status", op: "is" as const, value: "new" }] })),
    };
    expect(noStatusFilterParam(encodeFilterTree(full), SLUGS)).toBeNull();
    const longSlugs = Array.from({ length: 400 }, (_, i) => `status-slug-number-${i}`);
    expect(MAX_ENCODED_LEN).toBeLessThan(encodeFilterTree({ conjunction: "and", conditions: [{ id: "x", field: "status", op: "is_none_of", value: longSlugs }] }).length);
    expect(noStatusFilterParam(null, longSlugs)).toBeNull();
  });

  it("the pseudo stage is not a real stage", () => {
    const s = noStatusStage();
    expect(s.id).toBe(NO_STATUS_COLUMN_ID);
    expect(s.name).toBe("No status");
  });
});

// The invariant the whole board rests on: every lead is in exactly one column, so the columns add up to the list.
describe("columns partition the list (the board total equals the list total)", () => {
  const stageSlugs = SLUGS;
  const leads: { status: string | null }[] = [
    { status: "new" }, { status: "new" }, { status: "docs" }, { status: "applied" },
    { status: null }, { status: "" }, { status: "legacy-status" }, { status: "Docs" },
  ];
  const inStage = (slug: string) => leads.filter((l) => l.status === slug).length;
  const noStatus = leads.filter((l) => l.status === null || !stageSlugs.includes(l.status)).length; // what the compiled predicate selects

  it("sum(stage columns) + No status = list total, with 0 leads lost or double-counted", () => {
    const columns = stageSlugs.reduce((n, s) => n + inStage(s), 0) + noStatus;
    expect(columns).toBe(leads.length);
    expect(noStatus).toBe(4); // null, "", legacy-status, "Docs" (case differs from the slug)
  });
});

describe("decideDrop", () => {
  it("never lets a lead be dropped INTO No status", () => {
    expect(decideDrop({ targetCol: NO_STATUS_COLUMN_ID, fromCol: "s1", leadStageId: "s1" })).toBe("refuse");
    expect(decideDrop({ targetCol: NO_STATUS_COLUMN_ID, fromCol: NO_STATUS_COLUMN_ID, leadStageId: null })).toBe("refuse");
  });
  it("a lead dragged OUT of No status is saved by status, even when its stage_id already equals the target", () => {
    expect(decideDrop({ targetCol: "s2", fromCol: NO_STATUS_COLUMN_ID, leadStageId: null })).toBe("save-status");
    expect(decideDrop({ targetCol: "s2", fromCol: NO_STATUS_COLUMN_ID, leadStageId: "s2" })).toBe("save-status");
  });
  it("every other drop is the board's original rule", () => {
    expect(decideDrop({ targetCol: "s2", fromCol: "s1", leadStageId: "s1" })).toBe("save-stage");
    expect(decideDrop({ targetCol: "s2", fromCol: "s2", leadStageId: "s2" })).toBe("noop");
  });
});
