import type { BrandedBrand } from "./branded-message";

// Inputs whose OUTPUT at commit 249b8583 (before EDGEX-237) is stored in fixtures/classic-249b8583.json.
// A non-education tenant must keep producing exactly those strings.
const ICONS = "https://app.example.com/email/social";
const links = {
  website: "https://www.example.com", facebook: "https://facebook.com/x", instagram: "https://instagram.com/x",
  privacy: "https://example.com/privacy", terms: "https://example.com/terms",
};
const base = { name: "Mobilise", logoUrl: "https://cdn.example.com/logo.png", color: "#0D1282", accent: "#FDED22", helpEmail: "hello@mobilise.agency" };
export const CLASSIC_CASES: { brand: BrandedBrand; address: string | null }[] = [
  { brand: base, address: "12 King St, Sydney" },
  { brand: { ...base, links, iconBase: ICONS }, address: "12 King St, Sydney" },
  { brand: { ...base, links, iconBase: null }, address: null },
  { brand: { ...base, helpEmail: null, accent: null }, address: "A&B <Road>" },
];
