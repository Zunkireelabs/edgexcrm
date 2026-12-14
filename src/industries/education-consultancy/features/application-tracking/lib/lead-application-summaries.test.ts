import { describe, it, expect } from "vitest";
import { groupSummaries, SUMMARY_SELECT } from "./lead-application-summaries";

const row = (id: string, extra: Record<string, unknown> = {}) => ({
  id, lead_id: "l1", university_name: `Uni ${id}`, program_name: "MBA", intake_term: null, intake_start_date: null,
  position: null, created_at: `2026-01-0${id}T00:00:00Z`, application_stages: null, ...extra,
});

describe("lead application summaries: countries (EDGEX-235)", () => {
  it("selects the countries column, keeping the !inner lead embed", () => {
    expect(SUMMARY_SELECT).toContain("countries");
    expect(SUMMARY_SELECT).toContain("leads!applications_lead_id_fkey!inner(id)");
  });
  it("maps countries through; a missing / null value becomes []", () => {
    const out = groupSummaries([row("1", { countries: ["UK", "Ireland"] }), row("2", { countries: null }), row("3")] as never);
    expect(out.l1.map((s) => s.countries)).toEqual([["UK", "Ireland"], [], []]);
  });
});
