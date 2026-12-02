import { describe, it, expect } from "vitest";
import { parseBannerParams, parseIconParams } from "./email-asset-params";

const sp = (q: string) => new URLSearchParams(q);

describe("email asset params (whitelist)", () => {
  it("accepts a known icon, 6-digit hex colours and a bounded size", () => {
    expect(parseIconParams(sp("name=plane&fg=0d1475&bg=FFF4CC&size=56"))).toEqual({ name: "plane", fg: "#0D1475", bg: "#FFF4CC", size: 56 });
    expect(parseBannerParams(sp("icon=cap&color=0D1475&accent=F2C230"))).toEqual({ icon: "cap", color: "#0D1475", accent: "#F2C230" });
  });
  it("rejects unknown icon names, non-hex or short colours and silly sizes", () => {
    expect(parseIconParams(sp("name=../../etc&fg=0D1475&bg=FFF4CC"))).toBeNull();
    expect(parseIconParams(sp("name=plane&fg=red&bg=FFF4CC"))).toBeNull();
    expect(parseIconParams(sp("name=plane&fg=0D1475&bg=FFF"))).toBeNull();
    expect(parseIconParams(sp("name=plane&fg=%23zzzzzz&bg=FFF4CC"))).toBeNull();
    expect(parseIconParams(sp("name=plane&fg=0D1475&bg=FFF4CC&size=5000"))).toBeNull();
    expect(parseIconParams(sp("name=plane&fg=0D1475&bg=FFF4CC&size=abc"))).toBeNull();
    expect(parseBannerParams(sp("icon=heart&color=0D1475&accent=F2C230"))).toBeNull();
    expect(parseBannerParams(sp("icon=cap&color=0D1475"))).toBeNull();
  });
});
