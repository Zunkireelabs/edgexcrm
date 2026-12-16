import { describe, expect, it } from "vitest";
import { canOpenNamedList, isNewLeadsStage, masterViewExcludeIds, namedStageListIds } from "./master-exclusion";
import { resolvePermissions } from "@/lib/api/permissions";
import type { FilterTree } from "@/lib/filters/types";

const lists = [
  { id: "L-app", is_archive: false, is_staging: false },
  { id: "L-new", is_archive: false, is_staging: true }, // intake, staging
  { id: "L-arch", is_archive: true, is_staging: false },
];
const stage = (ids: string[], conjunction: "and" | "or" = "and"): FilterTree => ({ conjunction, conditions: [{ id: "c", field: "stage", op: "is_any_of", value: ids }] });
const everyone = () => true;

describe("masterViewExcludeIds", () => {
  it("no stage filter: today's hide (archive + staging)", () => {
    expect(masterViewExcludeIds(lists, null, everyone)).toEqual(["L-new", "L-arch"]);
    expect(masterViewExcludeIds(lists, { conjunction: "and", conditions: [] }, everyone)).toEqual(["L-new", "L-arch"]);
  });
  it("a named intake list is no longer hidden; unnamed ones stay hidden", () => {
    expect(masterViewExcludeIds(lists, stage(["L-app", "L-new"]), everyone)).toEqual(["L-arch"]);
  });
  it("a caller who may not see the named list still gets it hidden (e.g. a counsellor and an admin-only list)", () => {
    expect(masterViewExcludeIds(lists, stage(["L-new"]), (id) => id !== "L-new")).toEqual(["L-new", "L-arch"]);
  });
  it("only a top-level AND counts: OR groups and other operators change nothing", () => {
    expect(masterViewExcludeIds(lists, stage(["L-new"], "or"), everyone)).toEqual(["L-new", "L-arch"]);
    const isNot: FilterTree = { conjunction: "and", conditions: [{ id: "c", field: "stage", op: "is", value: "L-new" }] };
    expect(namedStageListIds(isNot)).toEqual([]);
    const nested: FilterTree = { conjunction: "and", conditions: [], groups: [{ conjunction: "and", conditions: [{ id: "c", field: "stage", op: "is_any_of", value: ["L-new"] }] }] };
    expect(namedStageListIds(nested)).toEqual([]);
  });
});

describe("canOpenNamedList", () => {
  const v = (role: "owner" | "admin" | "staff") => ({ role, permissions: resolvePermissions(role, null), positionId: null });
  it("owner/admin open an all-access list; a branch manager (staff) never does", () => {
    expect(canOpenNamedList(v("owner"), { id: "L-new", access: { mode: "all" } })).toBe(true);
    expect(canOpenNamedList(v("admin"), { id: "L-new", access: { mode: "all" } })).toBe(true);
    expect(canOpenNamedList(v("staff"), { id: "L-new", access: { mode: "all" } })).toBe(false);
  });
});

describe("EDGEX-281 New Leads as a real stage", () => {
  const withSlugs = [
    { id: "L-new", slug: "new-leads", is_archive: false, is_staging: true },
    { id: "L-qc", slug: "migration-qc", is_archive: false, is_staging: true },
    { id: "L-arch", slug: "new-leads-archive", is_archive: true, is_staging: false },
  ];
  const alwaysShow = (l: { slug: string }) => isNewLeadsStage("education_consultancy", l);

  it("isNewLeadsStage: education + slug only (it_agency also has a new-leads slug)", () => {
    expect(isNewLeadsStage("education_consultancy", { slug: "new-leads" })).toBe(true);
    expect(isNewLeadsStage("it_agency", { slug: "new-leads" })).toBe(false);
    expect(isNewLeadsStage(null, { slug: "new-leads" })).toBe(false);
    expect(isNewLeadsStage("education_consultancy", { slug: "migration-qc" })).toBe(false);
  });
  it("shown when the caller can see it; Migration QC and archives stay hidden either way", () => {
    expect(masterViewExcludeIds(withSlugs, null, everyone, alwaysShow)).toEqual(["L-qc", "L-arch"]);
  });
  it("hidden when the caller cannot see it (staff, or the list's own access)", () => {
    expect(masterViewExcludeIds(withSlugs, null, (id) => id !== "L-new", alwaysShow)).toEqual(["L-new", "L-qc", "L-arch"]);
  });
  it("without the rule the output is as today", () => {
    expect(masterViewExcludeIds(withSlugs, null, everyone)).toEqual(["L-new", "L-qc", "L-arch"]);
  });
  it("the rule never lifts an archive", () => {
    expect(masterViewExcludeIds(withSlugs, null, everyone, () => true)).toEqual(["L-arch"]);
  });
});
