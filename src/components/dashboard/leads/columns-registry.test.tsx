import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactNode, ReactElement } from "react";
import { getLeadColumns } from "./columns-registry";
import type { Lead } from "@/types/database";

// Client-reported (2026-09-07): the Destinations filter showed "UK" and
// "🇬🇧 UK" as separate options. Traced to three display paths — the main
// "Destination" table column and the lead detail sidebar already normalized
// (destination-normalize.ts), but this custom-field fallback column (shown
// when a tenant has a custom field literally named "countries" or
// "field_of_study") did not, and rendered the raw, undecorated value.

function fakeLead(overrides: Partial<Lead> = {}): Lead {
  return {
    id: "lead-1",
    tenant_id: "tenant-1",
    destinations: [],
    field_of_study: null,
    custom_fields: {},
    ...overrides,
  } as unknown as Lead;
}

// renderTd always returns a <td>...</td> element in practice (this file's
// implementation never returns null/a string/etc directly) — narrowed here
// rather than typed that way in columns-registry.tsx itself, since the
// LeadColumn interface's renderTd: (..) => React.ReactNode signature is
// shared by every column, most of which legitimately return other node
// shapes.
function cellText(node: ReactNode): string {
  const el = node as ReactElement;
  const children = (el.props as { children: unknown }).children;
  return Array.isArray(children) ? children.filter((c) => typeof c === "string" || typeof c === "number").join("") : String(children ?? "");
}

describe("getLeadColumns — 'countries' custom-field fallback column normalization", () => {
  it("strips flag-emoji decoration from destinations before rendering", () => {
    const cols = getLeadColumns("education_consultancy", ["countries"]);
    const col = cols.find((c) => c.key === "cf:countries");
    expect(col).toBeDefined();
    const lead = fakeLead({ destinations: ["🇬🇧 UK", "🇮🇳 India"] });
    const rendered = col!.renderTd(lead, {} as never);
    expect(cellText(rendered)).toBe("UK, India");
  });

  it("still shows a value for leads with no decoration — not a regression to blank", () => {
    const cols = getLeadColumns("education_consultancy", ["countries"]);
    const col = cols.find((c) => c.key === "cf:countries")!;
    const lead = fakeLead({ destinations: ["Canada", "Australia"] });
    expect(cellText(col.renderTd(lead, {} as never))).toBe("Canada, Australia");
  });
});

describe("getLeadColumns — 'field_of_study' custom-field fallback column normalization", () => {
  it("strips decoration from field_of_study before rendering", () => {
    const cols = getLeadColumns("education_consultancy", ["field_of_study"]);
    const col = cols.find((c) => c.key === "cf:field_of_study")!;
    const lead = fakeLead({ field_of_study: "🎓 Computer Science" });
    expect(cellText(col.renderTd(lead, {} as never))).toBe("Computer Science");
  });
});

// Client-reported (2026-09-28): a contact form that only asks for country (never
// city, e.g. zunkireelabs.com's own site) always showed "—" in this column even
// though lead.country was captured correctly — this column only ever read city.
describe("getLeadColumns — 'location' column country fallback", () => {
  it("shows city alone when country is absent", () => {
    const cols = getLeadColumns("it_agency", []);
    const col = cols.find((c) => c.key === "location")!;
    const lead = fakeLead({ city: "Kathmandu", country: null });
    expect(cellText(col.renderTd(lead, {} as never))).toBe("Kathmandu");
  });

  it("falls back to country when city is absent", () => {
    const cols = getLeadColumns("it_agency", []);
    const col = cols.find((c) => c.key === "location")!;
    const lead = fakeLead({ city: null, country: "Nepal" });
    expect(cellText(col.renderTd(lead, {} as never))).toBe("Nepal");
  });

  it("combines city and country when both are present", () => {
    const cols = getLeadColumns("it_agency", []);
    const col = cols.find((c) => c.key === "location")!;
    const lead = fakeLead({ city: "Kathmandu", country: "Nepal" });
    expect(cellText(col.renderTd(lead, {} as never))).toBe("Kathmandu, Nepal");
  });

  it("still shows a — placeholder when neither city nor country is present", () => {
    const cols = getLeadColumns("it_agency", []);
    const col = cols.find((c) => c.key === "location")!;
    const lead = fakeLead({ city: null, country: null });
    const rendered = col.renderTd(lead, {} as never) as ReactElement;
    const cellChild = (rendered.props as { children: ReactElement }).children;
    expect((cellChild.props as { children: string }).children).toBe("—");
  });
});

// EDGEX-216: the Applications column (education only; no sort, no filter yet).
describe("the Applications column", () => {
  it("exists for education only, default visible, right after Stage", async () => {
    const edu = getLeadColumns("education_consultancy", []);
    const col = edu.find((c) => c.key === "applications");
    expect(col).toBeDefined();
    expect(col!.label).toBe("Applications");
    expect(col!.industries).toEqual(["education_consultancy"]);
    expect(col!.defaultVisible).toBe(true);
    const keys = edu.map((c) => c.key);
    expect(keys.indexOf("applications")).toBe(keys.indexOf("lead_type") + 1);
    for (const industry of ["it_agency", "travel_agency", "real_estate", "construction", null, undefined]) {
      expect(getLeadColumns(industry, []).some((c) => c.key === "applications")).toBe(false);
    }
  });
  it("is not in any other industry's default keys, and is in education's", async () => {
    const { getDefaultVisibleKeys } = await import("./columns-registry");
    expect(getDefaultVisibleKeys("education_consultancy")).toContain("applications");
    expect(getDefaultVisibleKeys("it_agency")).not.toContain("applications");
  });
  it("v2: 260 wide, has a cell, no sort and no filter field; education v2 defaults put it after Stage, others unchanged", async () => {
    const { v2For, v2DefaultKeysFor, V2_DEFAULT_KEYS } = await import("./table/v2-columns");
    const v = v2For("applications");
    expect(v.width).toBe(260);
    expect(v.cell).toBeTypeOf("function");
    expect(v.sort).toBeUndefined();
    expect(v.filterFieldKey).toBeUndefined();
    expect(v2DefaultKeysFor("education_consultancy").slice(0, 3)).toEqual(["lead_type", "applications", "assigned"]);
    expect(v2DefaultKeysFor("it_agency")).toBe(V2_DEFAULT_KEYS);
    expect(V2_DEFAULT_KEYS).not.toContain("applications");
  });
  it("legacy td: loading -> '…', none -> 'None', trash -> '—'", () => {
    const col = getLeadColumns("education_consultancy", []).find((c) => c.key === "applications")!;
    const lead = fakeLead({ first_name: "Ram", last_name: "Hari" } as Partial<Lead>);
    const ctxBase = { industryId: "education_consultancy" } as never;
    const html = (ctx: object) => renderToStaticMarkup(<table><tbody><tr>{col.renderTd(lead, { ...(ctxBase as object), ...ctx } as never)}</tr></tbody></table>);
    expect(html({ applicationsByLead: null })).toContain("Loading applications");
    expect(html({ applicationsByLead: null })).not.toContain("None");
    expect(html({ applicationsByLead: new Map() })).toContain("None");
    expect(html({ applicationsByLead: undefined })).not.toContain("None");
    expect(html({ applicationsByLead: new Map(), applicationsError: true })).not.toContain("None");
    expect(html({ applicationsByLead: new Map(), viewMode: "trash" })).not.toContain("None");
  });
});
