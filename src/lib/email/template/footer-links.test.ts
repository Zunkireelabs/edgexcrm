import { describe, expect, it } from "vitest";
import { cleanFooterLinks, cleanFooterUrl, hostOf } from "./footer-links";

describe("footer links cleaning", () => {
  it("keeps https URLs, trims them, drops unknown keys, http, javascript: and over-long values", () => {
    expect(cleanFooterUrl(" https://admizz.com/x ")).toBe("https://admizz.com/x");
    expect(cleanFooterUrl("http://admizz.com")).toBeNull();
    expect(cleanFooterUrl("javascript:alert(1)")).toBeNull();
    expect(cleanFooterUrl("https://a.com/" + "x".repeat(500))).toBeNull();
    expect(cleanFooterUrl(42)).toBeNull();
    expect(cleanFooterLinks({ website: "https://admizz.com", myspace: "https://m.com", x: "http://x.com" })).toEqual({ website: "https://admizz.com" });
  });
  it("null, arrays, junk and all-invalid give null", () => {
    for (const v of [null, undefined, [], "x", 3, {}, { website: "nope" }]) expect(cleanFooterLinks(v)).toBeNull();
  });
  it("shows the host without www", () => {
    expect(hostOf("https://www.admizzeducation.com/en?x=1")).toBe("admizzeducation.com");
  });
});
