import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HEAR_ABOUT_CATEGORY_MAP } from "./source-mapping";

const FILE = "300_lead_source_four_fields_backfill.sql";
const sql = readFileSync(join(process.cwd(), "supabase/migrations", FILE), "utf8");

describe("migration 300 (lead source four fields backfill)", () => {
  it("its hear_about CASE list equals HEAR_ABOUT_CATEGORY_MAP exactly", () => {
    const block = sql.split("-- HEAR_ABOUT_CATEGORY_MAP:BEGIN")[1]?.split("-- HEAR_ABOUT_CATEGORY_MAP:END")[0] ?? "";
    const pairs = [...block.matchAll(/\('([^']+)',\s*'([^']+)'\)/g)].map((m) => [m[1], m[2]]);
    expect(pairs).toEqual(HEAR_ABOUT_CATEGORY_MAP.map(([k, v]) => [k, v]));
  });

  it("self-records in the ledger under its own file name", () => {
    expect(sql).toContain(`VALUES ('${FILE}')`);
    expect(sql).toMatch(/ON CONFLICT \(version\) DO NOTHING/);
  });

  it("is transactional and only touches live education leads", () => {
    expect(sql).toMatch(/^BEGIN;/m);
    expect(sql).toMatch(/^COMMIT;/m);
    const updates = sql.match(/UPDATE public\.leads l/g) ?? [];
    expect(updates.length).toBe(5);
    expect(sql.match(/l\.deleted_at IS NULL/g)?.length).toBeGreaterThanOrEqual(5);
    expect(sql.match(/industry_id = 'education_consultancy'/g)?.length).toBeGreaterThanOrEqual(5);
  });

  it("only fills empty values: every rule guards on an empty/generic target", () => {
    const rule = (n: number) => sql.split(`-- Rule ${n}:`)[1]?.split(/-- Rule \d:|GET DIAGNOSTICS/)[0] ?? "";
    expect(rule(1)).toMatch(/btrim\(coalesce\(l\.intake_medium, ''\)\) = ''/);
    expect(rule(2)).toMatch(/l\.intake_source <> 'website'/);
    expect(rule(3)).toMatch(/btrim\(coalesce\(l\.intake_source, ''\)\) = '' OR l\.intake_source = 'website'/);
    expect(rule(4)).toMatch(/btrim\(coalesce\(l\.intake_source, ''\)\) = '' OR l\.intake_source = 'website'/);
    expect(rule(5)).toMatch(/btrim\(coalesce\(l\.intake_account, ''\)\) = ''/);
  });

  it("does not move updated_at, and re-enables the trigger", () => {
    expect(sql).toContain("DISABLE TRIGGER trigger_leads_updated_at");
    expect(sql).toContain("ENABLE TRIGGER trigger_leads_updated_at");
    expect(sql).not.toMatch(/updated_at\s*=\s*(NOW|now)\(\)/);
  });

  it("carries the read-only dry-run SELECT and a rollback note", () => {
    expect(sql).toMatch(/DRY-RUN/);
    expect(sql).toMatch(/--\s+SELECT\s*\n--\s+count\(\*\)\s+AS education_leads/);
    expect(sql).toMatch(/Rollback:/);
  });

  it("makes no schema change", () => {
    expect(sql).not.toMatch(/CREATE (TABLE|INDEX|FUNCTION)|ALTER TABLE [^\n]*(ADD|DROP) COLUMN/i);
  });
});
