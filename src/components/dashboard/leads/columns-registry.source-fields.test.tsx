// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { render } from "@testing-library/react";
import type { Lead } from "@/types/database";
import { getLeadColumns, type LeadColumnCtx } from "./columns-registry";
import { sourceLabelMaps, mergeSourceOptions } from "@/lib/leads/source-options";

// EDGEX-204: the Leads list shows the same four values as the profile, with the option LABEL.

const lead = (over: Partial<Lead> = {}): Lead =>
  ({
    id: "l1",
    intake_source: "trade_show",
    intake_medium: "website_form",
    intake_account: null,
    intake_campaign: "spring",
    form_source: null,
    form_config_id: "f1",
    ...over,
  }) as unknown as Lead;

const ctx = (over: Partial<LeadColumnCtx> = {}): LeadColumnCtx =>
  ({
    formMap: { f1: "Registration Form" },
    sourceLabels: sourceLabelMaps({
      category: mergeSourceOptions("category"),
      channel: mergeSourceOptions("channel"),
      account: mergeSourceOptions("account", [{ value: "facebook_page", label: "Facebook Page" }]),
    }),
    ...over,
  }) as unknown as LeadColumnCtx;

function cell(industry: string, key: string, l: Lead, c: LeadColumnCtx = ctx()): string {
  const col = getLeadColumns(industry, []).find((x) => x.key === key);
  if (!col) throw new Error(`no column ${key}`);
  const { container } = render(
    <table>
      <tbody>
        <tr>{col.renderTd(l, c)}</tr>
      </tbody>
    </table>,
  );
  return container.textContent ?? "";
}

describe("education Source columns", () => {
  it("are named like the profile", () => {
    const cols = getLeadColumns("education_consultancy", []);
    const label = (k: string) => cols.find((c) => c.key === k)?.label;
    expect(label("source")).toBe("Source category");
    expect(label("source_channel")).toBe("Source channel");
    expect(label("source_account")).toBe("Source page / account");
    expect(label("campaign")).toBe("Campaign");
    expect(label("form")).toBe("Form");
  });

  it("all four are in the column manager's catalog (show/hide/reorder) and Form is hidden by default", () => {
    const cols = getLeadColumns("education_consultancy", []);
    for (const k of ["source", "source_channel", "source_account", "campaign", "form"]) expect(cols.some((c) => c.key === k && !c.required)).toBe(true);
    expect(cols.find((c) => c.key === "form")?.defaultVisible).toBe(false);
  });

  it("Source category shows the option label, not the form name or the slug", () => {
    expect(cell("education_consultancy", "source", lead())).toBe("Seminar / Event");
  });

  it("Source category now agrees with the profile when the form name differs (the reported bug)", () => {
    const text = cell("education_consultancy", "source", lead({ intake_source: "affiliate" }));
    expect(text).toBe("Affiliate");
    expect(text).not.toContain("Registration Form");
  });

  it("Source channel shows the channel label", () => {
    expect(cell("education_consultancy", "source_channel", lead())).toBe("Website form");
  });

  it("Source page / account shows the account label, falling back to form_source for display only", () => {
    expect(cell("education_consultancy", "source_account", lead({ intake_account: "facebook_page" }))).toBe("Facebook Page");
    expect(cell("education_consultancy", "source_account", lead({ intake_account: "My own page" }))).toBe("My own page");
    expect(cell("education_consultancy", "source_account", lead({ intake_account: null, form_source: "landing-uk" }))).toBe("landing-uk");
    expect(cell("education_consultancy", "source_account", lead({ intake_account: null, form_source: null }))).toBe("—");
  });

  it("Campaign shows the campaign; Form shows the form name", () => {
    expect(cell("education_consultancy", "campaign", lead())).toBe("spring");
    expect(cell("education_consultancy", "form", lead())).toBe("Registration Form");
    expect(cell("education_consultancy", "form", lead({ form_config_id: null }))).toBe("—");
  });

  it("an unknown stored value still reads well", () => {
    expect(cell("education_consultancy", "source", lead({ intake_source: "some_new_thing" }))).toBe("Some New Thing");
  });

  it("empty values show a dash", () => {
    const empty = lead({ intake_source: null, intake_medium: null, intake_campaign: null });
    for (const k of ["source", "source_channel", "campaign"]) expect(cell("education_consultancy", k, empty)).toBe("—");
  });
});

describe("other industries keep the old columns", () => {
  it("Source still shows the form name first; Medium and Campaign stay; no education-only columns appear", () => {
    const keys = getLeadColumns("it_agency", []).map((c) => c.key);
    expect(keys).toEqual(expect.arrayContaining(["source", "medium", "campaign"]));
    for (const k of ["source_channel", "source_account", "form"]) expect(keys).not.toContain(k);
    expect(cell("it_agency", "source", lead())).toBe("Registration Form");
    expect(getLeadColumns("it_agency", []).find((c) => c.key === "source")?.label).toBe("Source");
  });
});
