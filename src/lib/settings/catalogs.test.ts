import { describe, it, expect } from "vitest";
import { buildNavCatalog } from "./catalogs";

// EDGEX-216: Settings -> Positions must not offer a Pipeline page for education; everyone else is unchanged.
const keys = (industry: string | null | undefined) => buildNavCatalog(industry).map((i) => i.key);

describe("buildNavCatalog — /pipeline", () => {
  it("education offers /pipeline only as the EDGEX-306 add-on (Forms and Move to pipeline need the key)", () => {
    const k = keys("education_consultancy");
    expect(k.indexOf("/pipeline")).toBeGreaterThan(k.indexOf("/settings"));
    for (const key of ["/dashboard", "/leads", "/knowledge-bases", "/team", "/leave", "/attendance", "/settings"]) expect(k).toContain(key);
  });
  it("it_agency, real_estate, travel_agency, none and unknown industries still include /pipeline, in the same place", () => {
    for (const industry of ["it_agency", "real_estate", "travel_agency", "construction", null, undefined]) {
      const k = keys(industry);
      expect(k).toContain("/pipeline");
      expect(k.slice(0, 4)).toEqual(["/dashboard", "/leads", "/pipeline", "/knowledge-bases"]);
    }
  });
});

// EDGEX-306: a position moved off "All modules" must be able to keep every page the menu and routes check.
describe("buildNavCatalog — pages the menu checks", () => {
  it("education is offered every one of them", () => {
    const checked = ["/dashboard", "/leads", "/knowledge-bases", "/team", "/leave", "/attendance", "/settings", "/inbox", "/leads-organise", "/contacts", "/pipeline"];
    for (const key of checked) expect(keys("education_consultancy")).toContain(key);
  });
  it("no industry lists a page twice", () => {
    for (const industry of ["education_consultancy", "it_agency", "real_estate", "travel_agency", "construction", null]) {
      expect(new Set(keys(industry)).size).toBe(keys(industry).length);
    }
  });
});
