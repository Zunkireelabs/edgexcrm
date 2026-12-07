import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LEGACY_SOURCE_RULES, normalizeLegacyCategory, normalizeLegacySource, resolveSubmitAttribution } from "./source-mapping";
import { DEFAULT_SOURCE_OPTIONS } from "./source-options";

const empty = { intakeMedium: null, intakeAccount: null, intakeCampaign: null };
const run = (intakeSource: string | null, more: Partial<Record<"intakeMedium" | "intakeAccount" | "intakeCampaign", string | null>> = {}) =>
  normalizeLegacySource({ intakeSource, ...empty, ...more });

describe("normalizeLegacySource: every decided mapping", () => {
  it.each([
    ["Walk-In", "walk_in"],
    ["walk in", "walk_in"],
    ["  WALK-IN ", "walk_in"],
    ["Manual", "manual_entry"],
    ["Form", "website"],
    ["Website", "website"],
    ["Rku Alumni", "referral"],
  ])("%s -> %s", (raw, category) => {
    expect(run(raw).intake_source).toBe(category);
  });

  it("Instagram / Facebook -> social media, and the account is set only when empty", () => {
    expect(run("Instagram")).toMatchObject({ intake_source: "social_media", intake_account: "Instagram" });
    expect(run("facebook")).toMatchObject({ intake_source: "social_media", intake_account: "Facebook" });
    expect(run("Instagram", { intakeAccount: "Admizz official page" })).toMatchObject({ intake_source: "social_media", intake_account: "Admizz official page" });
    expect(run("Facebook", { intakeAccount: "  " }).intake_account).toBe("Facebook");
  });

  it("Api -> other; the channel becomes integration only when empty", () => {
    expect(run("Api")).toMatchObject({ intake_source: "other", intake_medium: "integration" });
    expect(run("Api", { intakeMedium: "website_form" })).toMatchObject({ intake_source: "other", intake_medium: "website_form" });
  });

  it("Admizz CRM Export (No Source) -> no category at all (never known)", () => {
    expect(run("Admizz CRM Export (No Source)").intake_source).toBeNull();
  });

  it("Worldcup-Predict-Win -> social media; the original text becomes the campaign only when empty", () => {
    expect(run("Worldcup-Predict-Win")).toMatchObject({ intake_source: "social_media", intake_campaign: "Worldcup-Predict-Win" });
    expect(run("Worldcup-Predict-Win", { intakeCampaign: "spring" })).toMatchObject({ intake_source: "social_media", intake_campaign: "spring" });
  });

  it.each(["Agentics Leads", "Sms-Smoke", "Something Else", "walk_in", "social_media", "referral", "website", "other"])(
    "%s is left unchanged",
    (raw) => {
      expect(run(raw)).toEqual({ intake_source: raw, intake_medium: null, intake_account: null, intake_campaign: null });
    },
  );

  it("is idempotent: mapping the result again changes nothing", () => {
    for (const rule of LEGACY_SOURCE_RULES) {
      for (const m of rule.match) {
        const once = run(m);
        const twice = normalizeLegacySource({ intakeSource: once.intake_source, intakeMedium: once.intake_medium, intakeAccount: once.intake_account, intakeCampaign: once.intake_campaign });
        expect(twice).toEqual(once);
      }
    }
  });

  it("every category it produces is a real option (or empty)", () => {
    const values = DEFAULT_SOURCE_OPTIONS.category.map((o) => o.value);
    for (const rule of LEGACY_SOURCE_RULES) if (rule.category) expect(values).toContain(rule.category);
  });

  it("no input: empty stays empty; the normalised category helper agrees", () => {
    expect(run(null).intake_source).toBeNull();
    expect(normalizeLegacyCategory("Walk-In")).toBe("walk_in");
    expect(normalizeLegacyCategory(null)).toBeNull();
  });
});

describe("migration 301 matches the TS table", () => {
  const sql = readFileSync(join(process.cwd(), "supabase/migrations/301_lead_source_legacy_values.sql"), "utf8");

  it("its VALUES list equals LEGACY_SOURCE_RULES row for row", () => {
    const block = sql.split("-- LEGACY_SOURCE_RULES:BEGIN")[1]?.split("-- LEGACY_SOURCE_RULES:END")[0] ?? "";
    const lit = (t: string) => (t === "NULL" ? null : t.startsWith("'") ? t.slice(1, -1) : t === "true");
    const rows = [...block.matchAll(/\(\s*('[^']*'|NULL)\s*,\s*('[^']*'|NULL)\s*,\s*('[^']*'|NULL)\s*,\s*(true|false)\s*,\s*('[^']*'|NULL)\s*\)/g)].map((m) => ({
      match: lit(m[1]),
      category: lit(m[2]),
      account: lit(m[3]),
      campaign: lit(m[4]),
      medium: lit(m[5]),
    }));
    const expected = LEGACY_SOURCE_RULES.flatMap((r) =>
      r.match.map((match) => ({
        match,
        category: r.category,
        account: r.account ?? null,
        campaign: r.campaignFromOriginal === true,
        medium: r.mediumIfEmpty ?? null,
      })),
    );
    expect(rows).toEqual(expected);
  });

  it("is one transaction, self-recorded, education + live leads only, count-guarded, updated_at untouched, no schema change", () => {
    expect(sql).toMatch(/^BEGIN;/m);
    expect(sql).toMatch(/^COMMIT;/m);
    expect(sql).toContain("VALUES ('301_lead_source_legacy_values.sql')");
    expect(sql).toMatch(/ON CONFLICT \(version\) DO NOTHING/);
    expect(sql.match(/industry_id = 'education_consultancy'/g)?.length).toBeGreaterThanOrEqual(4);
    expect(sql.match(/l\.deleted_at IS NULL/g)?.length).toBeGreaterThanOrEqual(4);
    expect(sql).toMatch(/RAISE EXCEPTION '301: lead count changed/);
    expect(sql).toContain("DISABLE TRIGGER trigger_leads_updated_at");
    expect(sql).toContain("ENABLE TRIGGER trigger_leads_updated_at");
    expect(sql).not.toMatch(/updated_at\s*=\s*(NOW|now)\(\)/);
    expect(sql).not.toMatch(/CREATE (TABLE|INDEX|FUNCTION)|ALTER TABLE [^\n]*(ADD|DROP) COLUMN/i);
  });

  it("never overwrites a filled account / campaign / channel", () => {
    expect(sql).toMatch(/r\.account IS NOT NULL AND btrim\(coalesce\(l\.intake_account, ''\)\) = ''/);
    expect(sql).toMatch(/r\.campaign_from_original AND btrim\(coalesce\(l\.intake_campaign, ''\)\) = ''/);
    expect(sql).toMatch(/r\.medium_if_empty IS NOT NULL AND btrim\(coalesce\(l\.intake_medium, ''\)\) = ''/);
  });

  it("carries the dry-run that lists every distinct education intake_source with counts, and a rollback note", () => {
    expect(sql).toMatch(/DRY-RUN/);
    expect(sql).toMatch(/--\s+SELECT intake_source, count\(\*\) AS leads/);
    expect(sql).toMatch(/GROUP BY intake_source/);
    expect(sql).toMatch(/Rollback:/);
  });
});

describe("writers normalise at write time (education only)", () => {
  const edu = { isEducation: true, attribution: null, customFields: {} as Record<string, unknown> };

  it("public form: a legacy value sent by a form or its default is mapped; a ref code still wins over a generic one", () => {
    expect(resolveSubmitAttribution({ ...edu, body: { intake_source: "Walk-In" } }).intake_source).toBe("walk_in");
    expect(resolveSubmitAttribution({ ...edu, body: {}, attribution: { default_source: "Form" } }).intake_source).toBe("website");
    expect(resolveSubmitAttribution({ ...edu, body: { intake_source: "Form" }, customFields: { ref_code: "A1" } }).intake_source).toBe("affiliate");
  });

  it("public form, other industries: untouched", () => {
    expect(resolveSubmitAttribution({ isEducation: false, body: { intake_source: "Walk-In" }, customFields: {}, attribution: null }).intake_source).toBe("Walk-In");
  });

  const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");
  it("the integration route, the leads POST route and the public submit route all go through the mapping, gated on education", () => {
    const integ = read("src/app/(main)/api/v1/integrations/crm/leads/route.ts");
    expect(integ).toMatch(/normalizeLegacySource\(/);
    expect(integ).toMatch(/tenantIndustryId === "education_consultancy"\s*\?\s*normalizeLegacySource/);
    const leads = read("src/app/(main)/api/v1/leads/route.ts");
    expect(leads).toMatch(/tenant\.industry_id === "education_consultancy" && typeof body\.intake_source === "string"[\s\S]{0,400}normalizeLegacySource\(/);
    const submit = read("src/app/api/public/submit/[tenantSlug]/[formSlug]/route.ts");
    expect(submit).toMatch(/normalizeLegacyCategory\(/);
    expect(submit).toMatch(/resolveSubmitAttribution\(/);
  });
});
