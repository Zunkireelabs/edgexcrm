// EDGEX-236 Phase 2 guard: every pick-one dropdown is the shared Select / SearchableSelect. A native
// <select> anywhere in app code fails this test. Allowlist: the one test-only stand-in for Radix Select.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../..");
const ALLOW = new Set(["industries/_shared/features/outreach/ui/test-select-mock.tsx"]);

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (p.endsWith(".tsx") && !/\.test\.tsx$/.test(p)) out.push(p);
  }
  return out;
}

describe("no native <select>", () => {
  it("scans a plausible number of files", () => {
    expect(walk(ROOT).length).toBeGreaterThan(300);
  });
  it("finds none outside the allowlist", () => {
    const hits = walk(ROOT)
      .map((f) => path.relative(ROOT, f))
      .filter((rel) => !ALLOW.has(rel))
      .filter((rel) => /<select[\s>]/.test(fs.readFileSync(path.join(ROOT, rel), "utf8")));
    expect(hits).toEqual([]);
  });
});
