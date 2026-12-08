import { describe, it, expect } from "vitest";
import { NEUTRAL_TINT, contrastRatio, relativeLuminance, statusTint } from "./status-tint";

// EDGEX-225: tints stay very soft for every tenant colour, and the status name always reads (WCAG AA).
const COLOURS: [string, string | null][] = [
  ["red", "#ef4444"], ["yellow", "#facc15"], ["orange", "#ea7a2b"], ["blue", "#3b82f6"], ["green", "#16a34a"],
  ["near-black", "#111111"], ["white", "#ffffff"], ["invalid", "abc"], ["null", null],
];

describe("statusTint", () => {
  it.each(COLOURS)("%s: never throws, very light bg, text >= 4.5:1 on bg", (_name, hex) => {
    expect(() => statusTint(hex)).not.toThrow();
    const t = statusTint(hex);
    expect(relativeLuminance(t.bg)).toBeGreaterThan(0.9);
    expect(contrastRatio(t.text, t.bg)).toBeGreaterThanOrEqual(4.5);
    for (const v of [t.bg, t.border, t.text, t.dot]) expect(v).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("bad, empty or missing colours give the neutral grey set", () => {
    for (const hex of ["abc", "", null, undefined, "#12", "red", "#ggg000"]) expect(statusTint(hex)).toEqual(NEUTRAL_TINT);
    expect(NEUTRAL_TINT.bg).toBe("#f6f7f9");
  });

  it("the dot is the colour itself; short hex is accepted", () => {
    expect(statusTint("#ea7a2b").dot).toBe("#ea7a2b");
    expect(statusTint("#f00").dot).toBe("#ff0000");
  });

  it("strong red is calmer than other colours (lower mix), so it never reads as an error", () => {
    const red = statusTint("#ef4444");
    // A 6% mix of #ef4444 would be #fef4f4; strong reds use ~4%, so the card top is lighter than that.
    expect(red.bg).toBe("#fef8f8");
    expect(relativeLuminance(red.bg)).toBeGreaterThan(relativeLuminance("#fef4f4"));
    expect(statusTint("#3b82f6").bg).toBe("#f3f8fe"); // other colours: ~6%
    expect(statusTint("#ea7a2b").bg).toBe("#fef7f2");
  });

  it("yellow and other light colours get a dark, readable text shade", () => {
    const y = statusTint("#facc15");
    expect(y.text).not.toBe("#facc15");
    expect(relativeLuminance(y.text)).toBeLessThan(0.2);
  });

  it("near-black still gives a very light tint (not grey)", () => {
    expect(relativeLuminance(statusTint("#111111").bg)).toBeGreaterThan(0.9);
  });

  it("white keeps a neutral card top but its own dot", () => {
    const w = statusTint("#ffffff");
    expect(w.bg).toBe(NEUTRAL_TINT.bg);
    expect(w.border).toBe(NEUTRAL_TINT.border);
    expect(w.dot).toBe("#ffffff");
  });
});
