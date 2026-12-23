import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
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

/** Keys a position can't be asked to tick, with why. */
const NOT_OFFERED: Record<string, string> = {
  "/home": "the menu always shows it",
  "/people": "only the IT agency menu has it",
};

const SRC = join(__dirname, "../..");
const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sources(join(dir, e.name)) : /\.tsx?$/.test(e.name) && !e.name.includes(".test.") ? [join(dir, e.name)] : [],
  );

/** Read from the source, so a new page can't be forgotten: canSeeNav(x, "/..."), navAllowed("/..."), and the shell's universal items. */
function checkedKeys(): Set<string> {
  const found = new Set<string>();
  const add = (text: string, pattern: RegExp) => { for (const m of text.matchAll(pattern)) found.add(m[1]); };
  for (const file of sources(SRC)) add(readFileSync(file, "utf8"), /canSeeNav\([^()"']*,\s*["'](\/[^"']*)["']\)/g);
  const shell = readFileSync(join(SRC, "components/dashboard/shell.tsx"), "utf8");
  add(shell, /navAllowed\(["'](\/[^"']*)["']\)/g);
  for (const block of shell.match(/const UNIVERSAL_NAV_\w+[^=]*= \[[\s\S]*?\n\];/g) ?? []) add(block, /href: "(\/[^"]*)"/g);
  return found;
}

// EDGEX-306: a position moved off "All modules" must be able to keep every page the menu and routes check.
describe("buildNavCatalog — pages the menu checks", () => {
  it("education is offered every key that the menu and canSeeNav check", () => {
    const offered = keys("education_consultancy");
    expect(checkedKeys().size).toBeGreaterThan(12); // the scan itself still works
    const missing = [...checkedKeys()].filter((k) => !offered.includes(k) && !(k in NOT_OFFERED));
    expect(missing).toEqual([]);
  });
  it("no industry lists a page twice", () => {
    for (const industry of ["education_consultancy", "it_agency", "real_estate", "travel_agency", "construction", null]) {
      expect(new Set(keys(industry)).size).toBe(keys(industry).length);
    }
  });
});
