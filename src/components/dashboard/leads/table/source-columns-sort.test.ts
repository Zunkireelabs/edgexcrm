import { describe, expect, it } from "vitest";
import { v2For } from "./v2-columns";
import { leadFields } from "@/lib/filters/registry/leads";
import { COLUMN_SORT_FIELD, SORT_FIELD_TO_API } from "@/lib/leads/sort-fields";
import { SORT_OPTIONS, sortOption } from "../toolbar/sort-options";

// EDGEX-204 follow-up: the v2 grid sorts from `column.v2.sort`, so the four profile Source columns must carry one that
// the server accepts, and the "Sorted by" chip must be able to name it.

const registry = leadFields({ tz: "UTC", now: new Date(0), industryId: "education_consultancy", permissions: {} });

describe.each([
  ["source", "source", "intake_source"],
  ["source_channel", "medium", "intake_medium"],
  ["source_account", "account", "intake_account"],
  ["campaign", "campaign", "intake_campaign"],
])("v2 column %s", (columnKey, sortField, sortColumn) => {
  it("carries a sort key", () => {
    expect(v2For(columnKey).sort).toBe(sortField);
  });

  it("resolves to an allow-listed, sortable registry field on the right column", () => {
    const apiKey = SORT_FIELD_TO_API[v2For(columnKey).sort as keyof typeof SORT_FIELD_TO_API];
    expect(apiKey).toBeDefined();
    expect(registry[apiKey].sortable).toBe(true);
    expect(registry[apiKey].sortColumns).toEqual([sortColumn]);
  });

  it("agrees with the older header-sort map", () => {
    expect(COLUMN_SORT_FIELD[columnKey]).toBe(v2For(columnKey).sort);
  });

  it("is named by the 'Sorted by' chip (not the Last activity fallback)", () => {
    expect(SORT_OPTIONS.some((o) => o.key === sortField)).toBe(true);
    expect(sortOption(sortField).key).toBe(sortField);
  });
});
