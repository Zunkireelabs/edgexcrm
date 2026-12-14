// EDGEX-224 part 3a guard: Dialogs and Sheets never close on an outside click. The opt-out
// (`dismissOnOutsideClick`) is for read-only previews only; every use must be on this allowlist.
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const ROOT = join(__dirname, "../../..");
const SRC = join(ROOT, "src");

/** Files allowed to pass `dismissOnOutsideClick`. Empty on purpose: add one only with a reviewer's OK. */
const ALLOWED: string[] = [];

/** The shared pieces that define the prop. */
const DEFINERS = new Set(["src/components/ui/dialog.tsx", "src/components/ui/sheet.tsx"]);

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) out.push(full);
  }
  return out;
}

describe("dismissOnOutsideClick allowlist", () => {
  it("is used only by allowlisted files", () => {
    const offenders = walk(SRC)
      .map((f) => relative(ROOT, f))
      .filter((f) => !DEFINERS.has(f) && !ALLOWED.includes(f))
      .filter((f) => readFileSync(join(ROOT, f), "utf8").includes("dismissOnOutsideClick"));
    expect(offenders).toEqual([]);
  });
});
