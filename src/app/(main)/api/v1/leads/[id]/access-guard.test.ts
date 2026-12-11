import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// Every route under leads/[id]/ must use the shared access rules, never a hand-rolled
// "is this user the assignee" copy (EDGEX-246: 9 copies had drifted and locked collaborators out).

const ROOT = __dirname;

// Files allowed to keep their own check, each with the reason.
const ALLOWLIST: Record<string, string> = {
  "route.ts": "the original rule; canViewLead mirrors its GET",
};

// Either order: `x.assigned_to === auth.userId` or `auth.userId !== x.assigned_to`.
const HAND_ROLLED = /assigned_to\s*(===|!==)\s*auth\.userId|auth\.userId\s*(===|!==)\s*[\w.?]*assigned_to/;

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return routeFiles(full);
    return name === "route.ts" ? [full] : [];
  });
}

describe("leads/[id] access guard", () => {
  const files = routeFiles(ROOT);

  it("catches both orders of the comparison (sanity)", () => {
    for (const code of [
      "lead.assigned_to === auth.userId",
      "m.assigned_to !== auth.userId",
      "auth.userId === lead.assigned_to",
      "auth.userId !== leadRow?.assigned_to",
    ]) expect(code).toMatch(HAND_ROLLED);
    expect("assignedTo === auth.userId").not.toMatch(HAND_ROLLED);
  });

  it("finds the lead routes (sanity)", () => {
    expect(files.length).toBeGreaterThan(20);
  });

  it.each(files.map((f) => relative(ROOT, f)))("%s has no hand-rolled own-scope check", (rel) => {
    if (ALLOWLIST[rel]) return;
    const hit = readFileSync(join(ROOT, rel), "utf8").match(HAND_ROLLED);
    expect(
      hit,
      `${rel} hand-rolls "${hit?.[0]}". Use canViewLead (reads), isLeadAssignee (assignee-only writes) or requireLeadAccess (edits) instead.`,
    ).toBeNull();
  });
});
