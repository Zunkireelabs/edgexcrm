import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyAliasesToKeyedRecord, applyColumnKeyAliases, EDUCATION_COLUMN_KEY_ALIASES } from "./column-key-aliases";
import { loadColumnPrefs } from "./column-prefs";
import { gridPrefsKey, loadGridPrefs } from "@/components/dashboard/leads/table/grid-prefs";
import { getLeadColumns } from "@/components/dashboard/leads/columns-registry";

// EDGEX-204: a column layout saved before the rename (Medium / Form Source) must keep working.

const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
});
afterEach(() => vi.unstubAllGlobals());

const validKeys = getLeadColumns("education_consultancy", []).filter((c) => !c.required).map((c) => c.key);

describe("applyColumnKeyAliases", () => {
  it("renames old keys in place and keeps order", () => {
    expect(applyColumnKeyAliases(["email", "medium", "campaign", "form_source"], EDUCATION_COLUMN_KEY_ALIASES)).toEqual([
      "email", "source_channel", "campaign", "source_account",
    ]);
  });
  it("drops a duplicate when both the old and the new key were saved", () => {
    expect(applyColumnKeyAliases(["source_channel", "medium"], EDUCATION_COLUMN_KEY_ALIASES)).toEqual(["source_channel"]);
  });
  it("is a no-op without aliases (other industries)", () => {
    expect(applyColumnKeyAliases(["medium", "form_source"], undefined)).toEqual(["medium", "form_source"]);
  });
  it("renames labels / widths and lets an explicit new-key entry win", () => {
    expect(applyAliasesToKeyedRecord({ medium: 1, form_source: 2, email: 3 }, EDUCATION_COLUMN_KEY_ALIASES)).toEqual({ source_channel: 1, source_account: 2, email: 3 });
    expect(applyAliasesToKeyedRecord({ medium: 1, source_channel: 9 }, EDUCATION_COLUMN_KEY_ALIASES)).toEqual({ source_channel: 9 });
  });
});

describe("old saved column layouts still load (education)", () => {
  it("the education catalog has the four Source columns, the optional Form column and no Medium / Form Source", () => {
    for (const k of ["source", "source_channel", "source_account", "campaign", "form"]) expect(validKeys).toContain(k);
    expect(validKeys).not.toContain("medium");
    expect(validKeys).not.toContain("form_source");
  });

  it("legacy Edit-columns prefs: medium / form_source come back as Source channel / Source page / account", () => {
    store.set("leads_columns_t1_u1", JSON.stringify({ v: 1, columns: ["email", "source", "form_source", "medium", "campaign"] }));
    expect(loadColumnPrefs("t1", "u1", validKeys, ["email"], undefined, EDUCATION_COLUMN_KEY_ALIASES)).toEqual([
      // EDGEX-216: an old saved layout gets the new "applications" column once (lib/leads/introduced-columns.ts; no lead_type here, so at the end).
      "email", "source", "source_account", "source_channel", "campaign", "applications",
    ]);
  });

  it("without the aliases (another industry) the saved keys are untouched", () => {
    const keys = getLeadColumns("it_agency", []).filter((c) => !c.required).map((c) => c.key);
    expect(keys).toContain("medium");
    store.set("leads_columns_t1_u1", JSON.stringify({ v: 1, columns: ["medium", "source"] }));
    expect(loadColumnPrefs("t1", "u1", keys, ["email"])).toEqual(["medium", "source"]);
  });

  it("v2 grid prefs: keys, pins, labels and widths follow the rename", () => {
    store.set(
      gridPrefsKey("t1", "u1"),
      JSON.stringify({
        v: 1,
        keys: ["email", "form_source", "medium"],
        pins: ["form_source"],
        labels: { medium: "How they came" },
        widths: { form_source: 300 },
      }),
    );
    const prefs = loadGridPrefs({ tenantId: "t1", userId: "u1", validKeys, defaultKeys: ["email"], aliases: EDUCATION_COLUMN_KEY_ALIASES });
    expect(prefs.keys).toEqual(expect.arrayContaining(["email", "source_account", "source_channel"]));
    expect(prefs.pins).toEqual(["source_account"]);
    expect(prefs.labels).toEqual({ source_channel: "How they came" });
    expect(prefs.widths).toEqual({ source_account: 300 });
  });
});
