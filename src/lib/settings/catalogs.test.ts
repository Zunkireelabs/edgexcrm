import { describe, it, expect } from "vitest";
import { buildNavCatalog } from "./catalogs";

// EDGEX-216: Settings -> Positions must not offer a Pipeline page for education; everyone else is unchanged.
const keys = (industry: string | null | undefined) => buildNavCatalog(industry).map((i) => i.key);

describe("buildNavCatalog — /pipeline", () => {
  it("education omits /pipeline but keeps the other universal pages", () => {
    const k = keys("education_consultancy");
    expect(k).not.toContain("/pipeline");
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
