import { describe, it, expect } from "vitest";
import { compileFilter, planFilter, type QueryBuilder } from "../compile";
import type { CompileCtx, FilterCondition, FilterTree } from "../types";
import { leadFields } from "./leads";
import { addOrMergeCondition } from "@/components/filters/condition-defaults";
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

// EDGEX-239 Part 3: "Leads 0" with Form = Find Your Destination + UK Education Expo 2026. Proven here from code:
// two Form values compile to ONE `form_config_id IN (a, b)` (an OR), never an AND, and two same-field picks fold into one condition.
const edu: CompileCtx = { tz: "UTC", now: new Date("2026-01-15T12:00:00.000Z"), industryId: "education_consultancy", permissions: {} };
const A = "11111111-1111-4111-8111-111111111111"; // Find Your Destination
const B = "22222222-2222-4222-8222-222222222222"; // UK Education Expo 2026
const tree = (...conditions: FilterCondition[]): FilterTree => ({ conjunction: "and", conditions });

describe("Form filter with two forms (EDGEX-239)", () => {
  it("is_any_of [A, B] compiles to a single IN (an OR) on form_config_id, not two ANDed filters", () => {
    const b = compileFilter(new Rec(), tree({ id: "c1", field: "form", op: "is_any_of", value: [A, B] }), leadFields(edu), edu);
    expect(b.calls).toEqual([`in(form_config_id,${JSON.stringify([A, B])})`]);
  });
  it("one form alone is `in` with one value; the two-value result is the union, so it can never be smaller than either alone", () => {
    const one = compileFilter(new Rec(), tree({ id: "c1", field: "form", op: "is_any_of", value: [A] }), leadFields(edu), edu);
    expect(one.calls).toEqual([`in(form_config_id,${JSON.stringify([A])})`]);
  });
  it("the values are the form-config ids (uuid), which is what leads carry in form_config_id: both survive the uuid guard", () => {
    expect(planFilter(tree({ id: "c1", field: "form", op: "is_any_of", value: [A, B] }), leadFields(edu), edu).ok).toBe(true);
    const b = compileFilter(new Rec(), tree({ id: "c1", field: "form", op: "is_any_of", value: [A, "Find Your Destination"] }), leadFields(edu), edu);
    expect(b.calls).toEqual([`in(form_config_id,${JSON.stringify([A])})`]); // a NAME instead of an id would be dropped, never ANDed
  });
  it("picking the second form folds into the first condition (one is_any_of [A, B]); two ANDed 'Form is X' would be 0 rows", () => {
    const first = { id: "c1", field: "form", op: "is_any_of" as const, value: [A] };
    const merged = addOrMergeCondition([first], { id: "c2", field: "form", op: "is_any_of", value: [B] });
    expect(merged).toHaveLength(1);
    expect(merged[0].value).toEqual([A, B]);
  });
});
