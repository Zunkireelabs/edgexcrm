import { describe, it, expect } from "vitest";
import { buildLeadAnswerRows, humanizeKey } from "./new-lead-answers";
import type { FormConfig, FormField } from "@/types/database";

function field(over: Partial<FormField> & { name: string }): FormField {
  return { label: over.name, type: "text", required: false, ...over };
}
function form(...fields: FormField[]): FormConfig {
  return { steps: [{ title: "s1", fields }] } as unknown as FormConfig;
}

describe("buildLeadAnswerRows — form fields", () => {
  it("keeps the form's field order and uses the field label", () => {
    const f = form(field({ name: "b", label: "Second" }), field({ name: "a", label: " First " }));
    expect(buildLeadAnswerRows(f, { a: "1", b: "2" })).toEqual([
      { label: "Second", value: "2" },
      { label: "First", value: "1" },
    ]);
  });

  it("walks every step in order and reads a lead column before custom_fields", () => {
    const f = { steps: [{ title: "1", fields: [field({ name: "city", label: "City" })] }, { title: "2", fields: [field({ name: "budget", label: "Budget" })] }] } as unknown as FormConfig;
    expect(buildLeadAnswerRows(f, { city: "Pokhara", custom_fields: { budget: "5000", city: "ignored" } })).toEqual([
      { label: "City", value: "Pokhara" },
      { label: "Budget", value: "5000" },
    ]);
  });

  it("select/radio show the option label, falling back to the raw value", () => {
    const opts = [{ label: "United Kingdom", value: "uk" }];
    const f = form(field({ name: "c", label: "Country", type: "select", options: opts }), field({ name: "r", label: "Pick", type: "radio", options: opts }));
    expect(buildLeadAnswerRows(f, { c: "uk", r: "other" })).toEqual([
      { label: "Country", value: "United Kingdom" },
      { label: "Pick", value: "other" },
    ]);
  });

  it("joins arrays, shows checkbox true as Yes, drops false", () => {
    const f = form(field({ name: "d", label: "Destinations" }), field({ name: "t", label: "Terms", type: "checkbox" }), field({ name: "n", label: "News", type: "checkbox" }));
    expect(buildLeadAnswerRows(f, { d: ["UK", "Canada"], t: true, n: false })).toEqual([
      { label: "Destinations", value: "UK, Canada" },
      { label: "Terms", value: "Yes" },
    ]);
  });

  it("skips file/email/tel fields, names shown elsewhere, intake_*/utm_* and empty values", () => {
    const f = form(
      field({ name: "cv", type: "file" }),
      field({ name: "mail", type: "email" }),
      field({ name: "mob", type: "tel" }),
      field({ name: "first_name" }),
      field({ name: "last_name" }),
      field({ name: "email" }),
      field({ name: "phone" }),
      field({ name: "intake_source" }),
      field({ name: "utm_campaign" }),
      field({ name: "e1" }),
      field({ name: "e2" }),
      field({ name: "e3" }),
      field({ name: "keep", label: "Keep" }),
    );
    const lead = { cv: "x.pdf", mail: "a@b.c", mob: "123", first_name: "A", last_name: "B", email: "a@b.c", phone: "1", intake_source: "fb", utm_campaign: "c", e1: "", e2: [], e3: null, keep: "yes" };
    expect(buildLeadAnswerRows(f, lead)).toEqual([{ label: "Keep", value: "yes" }]);
  });

  it("falls back to a humanized name when the label is empty", () => {
    expect(buildLeadAnswerRows(form(field({ name: "study_level", label: "  " })), { study_level: "Masters" })).toEqual([{ label: "Study level", value: "Masters" }]);
  });
});

describe("buildLeadAnswerRows — custom_fields the form does not list", () => {
  it("appends leftovers after the form fields with humanized labels, without repeating shown keys or objects", () => {
    const f = form(field({ name: "city", label: "City" }));
    const rows = buildLeadAnswerRows(f, {
      city: "Kathmandu",
      custom_fields: { preferred_intake: "Sept 2027", city: "dup", meta: { a: 1 }, intake_medium: "x", utm_source: "y", empty: "" },
    });
    expect(rows).toEqual([
      { label: "City", value: "Kathmandu" },
      { label: "Preferred intake", value: "Sept 2027" },
    ]);
  });

  it("humanizes snake_case, camelCase and kebab-case", () => {
    expect(humanizeKey("preferred_intake")).toBe("Preferred intake");
    expect(humanizeKey("englishTestScore")).toBe("English test score");
    expect(humanizeKey("year-of-passing")).toBe("Year of passing");
  });
});

describe("buildLeadAnswerRows — no form config", () => {
  it("lists the profile columns in order, then custom fields", () => {
    const rows = buildLeadAnswerRows(null, {
      country: "Nepal",
      city: "Pokhara",
      degree_level: "Bachelor",
      field_of_study: "IT",
      destinations: ["UK", "Australia"],
      custom_fields: { budget_npr: "2000000" },
    });
    expect(rows).toEqual([
      { label: "Destinations", value: "UK, Australia" },
      { label: "Field of study", value: "IT" },
      { label: "Degree level", value: "Bachelor" },
      { label: "City", value: "Pokhara" },
      { label: "Country", value: "Nepal" },
      { label: "Budget npr", value: "2000000" },
    ]);
  });
});

describe("buildLeadAnswerRows — limits and safety", () => {
  it("trims a value to 200 characters plus an ellipsis", () => {
    const [row] = buildLeadAnswerRows(form(field({ name: "n", label: "Note" })), { n: "x".repeat(500) });
    expect(row.value).toBe(`${"x".repeat(200)}…`);
  });

  it("caps at 15 rows, the last being a More row with the leftover count", () => {
    const fields = Array.from({ length: 20 }, (_, i) => field({ name: `f${i}`, label: `F${i}` }));
    const lead = Object.fromEntries(fields.map((f, i) => [f.name, `v${i}`]));
    const rows = buildLeadAnswerRows(form(...fields), lead);
    expect(rows).toHaveLength(15);
    expect(rows[13]).toEqual({ label: "F13", value: "v13" });
    expect(rows[14]).toEqual({ label: "More", value: "6 more answers in EdgeX" });
  });

  it("exactly 15 answers are all shown, no More row", () => {
    const fields = Array.from({ length: 15 }, (_, i) => field({ name: `f${i}` }));
    const rows = buildLeadAnswerRows(form(...fields), Object.fromEntries(fields.map((f) => [f.name, "v"])));
    expect(rows).toHaveLength(15);
    expect(rows.some((r) => r.label === "More")).toBe(false);
  });

  it("never throws on bad input", () => {
    expect(() => buildLeadAnswerRows({ steps: "nope" } as unknown as FormConfig, { custom_fields: "bad" })).not.toThrow();
    expect(() => buildLeadAnswerRows({ steps: [null, { fields: [null, 5] }] } as unknown as FormConfig, null as unknown as Record<string, unknown>)).not.toThrow();
    expect(buildLeadAnswerRows(undefined as unknown as FormConfig, {} as Record<string, unknown>)).toEqual([]);
  });
});

describe("buildLeadAnswerRows — limit: null (the lead page)", () => {
  it("returns every row with its full value", () => {
    const custom = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`k${i}`, "x".repeat(500)]));
    const rows = buildLeadAnswerRows(null, { custom_fields: custom }, { limit: null });
    expect(rows).toHaveLength(20);
    expect(rows[19].value).toHaveLength(500);
  });
});

describe("buildLeadAnswerRows — no flags (EDGEX-241)", () => {
  it("strips a flag from a value and skips a flag-only value", () => {
    const f = form(field({ name: "c", label: "Countries" }), field({ name: "x", label: "Flag" }));
    expect(buildLeadAnswerRows(f, { c: "🇬🇧 UK", x: "🇬🇧" })).toEqual([{ label: "Countries", value: "UK" }]);
  });
  it("keeps the line breaks of a multi-line answer", () => {
    expect(buildLeadAnswerRows(form(field({ name: "m", label: "Message" })), { m: "line 1\nline 2 🇬🇧" })).toEqual([{ label: "Message", value: "line 1\nline 2" }]);
  });
});
