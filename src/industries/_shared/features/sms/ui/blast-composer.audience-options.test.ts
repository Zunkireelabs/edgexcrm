// Regression guard for SMS-FIX-F11 (docs/SMS-FIX-F11-BRIEF.md): the Audience
// filter picker on the SMS blast composer rendered "No results found" for
// every enumerable field because blast-composer.tsx wired AdvancedFilterBar
// with no optionOverrides. buildAudienceOptionOverrides is the pure function
// that now supplies them — assert every field key it produces resolves to a
// non-empty option list given realistic fixture data, and that none of those
// keys have a static `field.options` on the registry (which would make
// use-filter-options.ts skip optionOverrides entirely and mask this bug).

import { describe, it, expect } from "vitest";
import { buildAudienceOptionOverrides } from "./blast-composer";
import { leadFields } from "@/lib/filters/registry/leads";
import type { CompileCtx } from "@/lib/filters/types";

const FIXTURE = {
  forms: [
    { id: "form-1", name: "Study Abroad Interest" },
    { id: "form-2", name: "Consultation Booking" },
  ],
  sourceFacet: [
    { name: "Facebook Ad", count: 4200 },
    { name: "Walk-in", count: 1100 },
  ],
  assigneeFacet: [
    { name: "unassigned", count: 300 },
    { name: "user-1", count: 900 },
  ],
  roster: [
    { user_id: "user-1", name: "Hardik" },
    { user_id: "user-2", name: "Manjila" },
  ],
  leadLists: [
    { id: "list-1", name: "Qualified", slug: "qualified", is_staging: false, is_archive: false },
    { id: "list-2", name: "Migration QC", slug: "migration-qc", is_staging: true, is_archive: false },
  ],
  fieldsOfStudy: ["Engineering & Technology", "Business & Management"],
  studyLevels: ["Undergraduate", "Postgraduate"],
};

// The exact six fields Sadin reported as broken on prod (SMS-FIX-F11-BRIEF.md).
const REPORTED_BROKEN_FIELDS = ["form", "source", "assignees", "collaborators", "status", "industry"];

describe("buildAudienceOptionOverrides — F-11 fix", () => {
  const overrides = buildAudienceOptionOverrides(FIXTURE);

  it.each(REPORTED_BROKEN_FIELDS)("resolves a non-empty option list for %s", (key) => {
    expect(overrides[key]?.length ?? 0).toBeGreaterThan(0);
  });

  it("also supplies tags (the one other dynamic field on this picker)", () => {
    expect(overrides.tags?.length ?? 0).toBeGreaterThan(0);
  });

  it("drops the 'unassigned' sentinel from the assignees facet (not a real filterable value here)", () => {
    expect(overrides.assignees?.some((o) => o.value === "unassigned")).toBe(false);
  });

  it("resolves assignee facet ids to real names via the roster, not raw user ids", () => {
    const assignee = overrides.assignees?.find((o) => o.value === "user-1");
    expect(assignee?.label).toBe("Hardik");
  });

  it("falls back to the raw id when the roster hasn't resolved yet (never blanks the picker)", () => {
    const withoutRoster = buildAudienceOptionOverrides({ ...FIXTURE, roster: [] });
    expect(withoutRoster.assignees?.find((o) => o.value === "user-1")?.label).toBe("user-1");
  });

  it("none of the reported-broken fields have a static registry `options` array (the actual root cause)", () => {
    const registry = leadFields({ tz: "UTC", now: new Date(0), industryId: "education_consultancy", permissions: {} } satisfies CompileCtx);
    for (const key of REPORTED_BROKEN_FIELDS) {
      expect(registry[key]?.options ?? []).toHaveLength(0);
    }
  });

  // F-11 addendum (docs/SMS-FIX-F11-BRIEF.md): stage (list_id) has the same
  // bug but was added by PR #405 after the original F-11 brief was written,
  // so it wasn't in Sadin's original report — kept as a separate assertion
  // rather than folded into REPORTED_BROKEN_FIELDS.
  //
  // SMS-Stage-parity fix (mirrors email-campaigns #454): this used to filter
  // out is_staging/is_archive lists, so Leads Organize (e.g. "Migration QC"),
  // Archive, and Delete lists never appeared as Stage options at all — SMS
  // has no separate hierarchical picker the way email does, so this flat
  // list IS the only source of Stage choices. Every list must now resolve,
  // tagged with the groupLabel that drives its chip's "Leads Organize: X" /
  // "Archive: X" / "Delete: X" prefix.
  it("resolves every lead list as a stage option, including Leads Organize/Archive/Delete", () => {
    const overrides = buildAudienceOptionOverrides({
      ...FIXTURE,
      leadLists: [
        { id: "list-1", name: "Qualified", slug: "qualified", is_staging: false, is_archive: false },
        { id: "list-2", name: "Migration QC", slug: "migration-qc", is_staging: true, is_archive: false },
        { id: "list-3", name: "Archived", slug: "archived", is_staging: false, is_archive: true },
        { id: "list-4", name: "Delete", slug: "delete", is_staging: false, is_archive: false },
      ],
    });
    expect(overrides.stage).toEqual([
      { value: "list-1", label: "Qualified", groupLabel: "Stage" },
      { value: "list-2", label: "Migration QC", groupLabel: "Leads Organize" },
      { value: "list-3", label: "Archived", groupLabel: "Archive" },
      { value: "list-4", label: "Delete", groupLabel: "Delete" },
    ]);
  });

  it("stage has no static registry `options` array either (same root cause class)", () => {
    const registry = leadFields({ tz: "UTC", now: new Date(0), industryId: "education_consultancy", permissions: {} } satisfies CompileCtx);
    expect(registry.stage?.options ?? []).toHaveLength(0);
  });

  // field_of_study/degree_level: same F-11 root cause reintroduced when
  // field_of_study's registry type changed from text->select (Admizz fixed-
  // dropdown request) and degree_level was added — both are select-type,
  // industryId-always-education-consultancy fields on this composer, so both
  // need a live optionOverrides entry or the picker shows an empty dropdown.
  it("resolves a non-empty option list for field_of_study and degree_level", () => {
    expect(overrides.field_of_study).toEqual([
      { value: "Engineering & Technology", label: "Engineering & Technology" },
      { value: "Business & Management", label: "Business & Management" },
    ]);
    expect(overrides.degree_level).toEqual([
      { value: "Undergraduate", label: "Undergraduate" },
      { value: "Postgraduate", label: "Postgraduate" },
    ]);
  });

  it("resolves a non-empty option list for heard_from (the select has no static registry options)", () => {
    expect(overrides.heard_from?.map((o) => o.value)).toEqual(["Student referral", "Social media", "Seminar / Event", "Direct / Google", "Promoter", "Branch", "Employee", "affiliate"]);
    expect(overrides.heard_from?.at(-1)?.label).toBe("Affiliate link");
    const registry = leadFields({ tz: "UTC", now: new Date(0), industryId: "education_consultancy", permissions: {} } satisfies CompileCtx);
    expect(registry.heard_from?.options ?? []).toHaveLength(0);
  });

  it("field_of_study/degree_level have no static registry `options` array either (same root cause class)", () => {
    const registry = leadFields({ tz: "UTC", now: new Date(0), industryId: "education_consultancy", permissions: {} } satisfies CompileCtx);
    expect(registry.field_of_study?.options ?? []).toHaveLength(0);
    expect(registry.degree_level?.options ?? []).toHaveLength(0);
  });
});
