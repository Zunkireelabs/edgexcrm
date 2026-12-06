import { describe, it, expect } from "vitest";
import { compileFilter, planFilter, type QueryBuilder } from "../compile";
import type { CompileCtx, FilterCondition, FilterTree } from "../types";
import { leadFields } from "./leads";
import { treeForFacetOption } from "../facet-tree";
import { COLUMN_SORT_FIELD, SORT_FIELD_TO_API } from "@/lib/leads/sort-fields";

// EDGEX-204: the four profile Source fields are all filterable (is / is_any_of / is_none_of / is_empty / is_not_empty) and
// sortable for education, and compile to the profile's own columns.

class Rec implements QueryBuilder {
  calls: string[] = [];
  private r(e: string): this { this.calls.push(e); return this; }
  eq(c: string, v: unknown) { return this.r(`eq(${c},${JSON.stringify(v)})`); }
  neq(c: string, v: unknown) { return this.r(`neq(${c},${JSON.stringify(v)})`); }
  is(c: string, v: null | boolean) { return this.r(`is(${c},${JSON.stringify(v)})`); }
  in(c: string, vs: readonly unknown[]) { return this.r(`in(${c},${JSON.stringify(vs)})`); }
  gt(c: string, v: unknown) { return this.r(`gt(${c},${JSON.stringify(v)})`); }
  gte(c: string, v: unknown) { return this.r(`gte(${c},${JSON.stringify(v)})`); }
  lt(c: string, v: unknown) { return this.r(`lt(${c},${JSON.stringify(v)})`); }
  lte(c: string, v: unknown) { return this.r(`lte(${c},${JSON.stringify(v)})`); }
  ilike(c: string, p: string) { return this.r(`ilike(${c},${p})`); }
  contains(c: string, v: readonly unknown[] | Record<string, unknown>) { return this.r(`contains(${c},${JSON.stringify(v)})`); }
  overlaps(c: string, v: readonly unknown[]) { return this.r(`overlaps(${c},${JSON.stringify(v)})`); }
  not(c: string, op: string, v: unknown) { return this.r(`not(${c},${op},${JSON.stringify(v)})`); }
  or(f: string) { return this.r(`or(${f})`); }
}

const edu: CompileCtx = { tz: "UTC", now: new Date("2026-01-15T12:00:00.000Z"), industryId: "education_consultancy", permissions: {} };
const other: CompileCtx = { ...edu, industryId: "it_agency" };
const registry = leadFields(edu);

const FIELDS = [
  { key: "source", column: "intake_source", label: "Source category" },
  { key: "source_channel", column: "intake_medium", label: "Source channel" },
  { key: "source_account", column: "intake_account", label: "Source page / account" },
  { key: "source_campaign", column: "intake_campaign", label: "Campaign" },
] as const;

const tree = (...conditions: FilterCondition[]): FilterTree => ({ conjunction: "and", conditions });
const cond = (field: string, op: FilterCondition["op"], value?: FilterCondition["value"]): FilterCondition =>
  value === undefined ? { id: "c1", field, op } : { id: "c1", field, op, value };

describe.each(FIELDS)("$label ($key)", ({ key, column, label }) => {
  it("carries the profile's name and is filterable and sortable", () => {
    expect(registry[key].label).toBe(label);
    expect(registry[key].filterable).toBe(true);
    expect(registry[key].sortable).toBe(true);
    expect(registry[key].sortColumns).toEqual([column]);
  });

  it("offers is / is not / any of / none of / is empty / is not empty", () => {
    const ops = registry[key].operators;
    expect(ops).toEqual(expect.arrayContaining(["is", "is_not", "is_any_of", "is_none_of", "is_empty", "is_not_empty"]));
  });

  it.each([
    ["is_any_of", ["a"]],
    ["is_any_of", ["a", "b"]],
    ["is_none_of", ["a", "b"]],
    ["is_empty", undefined],
    ["is_not_empty", undefined],
  ] as const)("%s compiles against the %s column", (op, value) => {
    const b = compileFilter(new Rec(), tree(cond(key, op, value as FilterCondition["value"])), registry, edu);
    expect(JSON.stringify(b.calls)).toContain(column);
  });

  it("an empty value list is refused instead of matching everything", () => {
    const plan = planFilter(tree(cond(key, "is_any_of", [])), registry, edu);
    const threw = (() => { try { compileFilter(new Rec(), tree(cond(key, "is_any_of", [])), registry, edu); return false; } catch { return true; } })();
    expect(!plan.ok || threw).toBe(true);
  });

  it("a facet option swaps only this field's own axis and keeps every other condition", () => {
    const other1 = cond("status", "is_any_of", ["contacted"]);
    const own = { ...cond(key, "is_any_of", ["old"]), id: "own" };
    const t = treeForFacetOption(tree(other1, own), key, "new");
    expect(t?.conditions.map((c) => c.field)).toEqual(["status", key]);
    expect(t?.conditions[1].value).toEqual(["new"]);
  });
});

describe("empty means NULL or blank for the three free columns", () => {
  it.each(["source_channel", "source_account", "source_campaign"])("%s is_empty matches '' as well as NULL", (key) => {
    const b = compileFilter(new Rec(), tree(cond(key, "is_empty")), registry, edu);
    const text = b.calls.join(" ");
    expect(text).toMatch(/is\.null|is\(/);
    expect(text).toMatch(/eq\.|""|''/);
  });
});

describe("education only", () => {
  it.each(["source_channel", "source_account", "source_campaign"])("%s is refused for another industry", (key) => {
    const plan = planFilter(tree(cond(key, "is_any_of", ["x"])), leadFields(other), other);
    expect(plan.ok).toBe(false);
  });

  it("the Source category filter (old key 'source') keeps compiling for every industry", () => {
    expect(planFilter(tree(cond("source", "is_any_of", ["referral"])), leadFields(other), other).ok).toBe(true);
  });
});

describe("sorting: every Source column header sorts by an allow-listed registry key", () => {
  it.each([
    ["source", "intake_source"],
    ["source_channel", "intake_medium"],
    ["source_account", "intake_account"],
    ["campaign", "intake_campaign"],
  ])("column %s sorts by %s", (columnKey, sortColumn) => {
    const sortField = COLUMN_SORT_FIELD[columnKey];
    expect(sortField).toBeDefined();
    const apiKey = SORT_FIELD_TO_API[sortField];
    expect(registry[apiKey]?.sortable).toBe(true);
    expect(registry[apiKey]?.sortColumns).toEqual([sortColumn]);
  });

  it("older sort keys (form_source, medium, campaign) are still accepted by the server", () => {
    for (const k of ["form_source", "intake_medium", "intake_campaign"]) expect(registry[k]?.sortable).toBe(true);
  });
});

describe("audience builders (email / SMS / outreach)", () => {
  it("do not offer the three Source value fields (no option list there), but keep Source category", async () => {
    const { forAudienceBuilder } = await import("./leads");
    const keys = forAudienceBuilder(Object.values(registry)).map((f) => f.key);
    expect(keys).toContain("source");
    for (const k of ["source_channel", "source_account", "source_campaign"]) expect(keys).not.toContain(k);
  });
});

describe("old saved views keep working", () => {
  it("every sort id a saved view or URL could carry before EDGEX-204 still resolves to an allow-listed registry key", () => {
    for (const id of ["source", "form_source", "medium", "campaign"] as const) {
      const apiKey = SORT_FIELD_TO_API[id];
      expect(apiKey, `sort id "${id}" no longer maps`).toBeDefined();
      expect(registry[apiKey]?.sortable).toBe(true);
    }
  });

  it("a saved filter on the old 'source' key still compiles, unchanged (same column, same predicate)", () => {
    const b = compileFilter(new Rec(), tree(cond("source", "is_any_of", ["google_ads", "referral"])), registry, edu);
    expect(b.calls).toEqual(["or(intake_source.in.(google_ads,referral))"]);
  });
});
