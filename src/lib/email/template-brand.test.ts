import { describe, expect, it } from "vitest";
import { buildTemplateBrand, footerStyleFor, iconBaseUrl } from "./template-brand";

describe("buildTemplateBrand: footer links (EDGEX-212)", () => {
  it("passes cleaned links on as brand.links; null / missing column / junk = none", () => {
    expect(buildTemplateBrand("Admizz", { footer_links: { website: "https://admizz.com", facebook: "http://x.com" } }, null).brand.links).toEqual({ website: "https://admizz.com" });
    for (const s of [{}, { footer_links: null }, { footer_links: "bad" }, null]) expect(buildTemplateBrand("Admizz", s, null).brand.links).toBeNull();
  });
  it("icons are hosted on our https app URL; a non-https app URL gives no icon base", () => {
    expect(iconBaseUrl("https://edgex.zunkireelabs.com/")).toBe("https://edgex.zunkireelabs.com/email/social");
    expect(iconBaseUrl("http://localhost:3000")).toBeNull();
    expect(iconBaseUrl("")).toBeNull();
  });
});

describe("footer style follows the tenant's industry (EDGEX-237)", () => {
  it("only education_consultancy gets the new footer; every other industry, a missing or unknown value = classic", () => {
    expect(footerStyleFor("education_consultancy")).toBe("education");
    for (const i of ["it_agency", "real_estate", "construction", "travel_agency", "general", "", "Education_Consultancy", null, undefined]) expect(footerStyleFor(i)).toBe("classic");
  });
  it("buildTemplateBrand sets it from the tenant row; no tenant row = classic", () => {
    expect(buildTemplateBrand("A", null, { industry_id: "education_consultancy" }).brand.footerStyle).toBe("education");
    expect(buildTemplateBrand("A", null, { industry_id: "it_agency" }).brand.footerStyle).toBe("classic");
    expect(buildTemplateBrand("A", null, null).brand.footerStyle).toBe("classic");
  });
});
