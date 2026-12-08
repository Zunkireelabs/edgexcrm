// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { loadColumnPrefs, saveColumnPrefs } from "./column-prefs";
import { loadGridPrefs, saveGridPrefs, gridPrefsKey } from "@/components/dashboard/leads/table/grid-prefs";

// EDGEX-216: a column added after a user saved their layout is introduced ONCE, then the layout is theirs.

const T = "t1";
const U = "u1";
const edu = ["lead_type", "applications", "email", "phone", "tags"]; // education's valid keys
const other = ["lead_type", "email", "phone", "tags"]; // a tenant of another industry: no "applications"
const defaults = ["lead_type", "applications", "email"];

beforeEach(() => localStorage.clear());

describe("legacy Edit-columns layout (loadColumnPrefs)", () => {
  it("adds the new column once, right after Stage, and saves it", () => {
    saveColumnPrefs(T, U, ["email", "lead_type", "phone"]);
    expect(loadColumnPrefs(T, U, edu, defaults)).toEqual(["email", "lead_type", "applications", "phone"]);
    expect(JSON.parse(localStorage.getItem(`leads_columns_${T}_${U}`)!).columns).toEqual(["email", "lead_type", "applications", "phone"]);
  });
  it("no Stage column in the layout: it goes at the end", () => {
    saveColumnPrefs(T, U, ["email", "phone"]);
    expect(loadColumnPrefs(T, U, edu, defaults)).toEqual(["email", "phone", "applications"]);
  });
  it("stays hidden after the user hides it (the layout is theirs from then on)", () => {
    saveColumnPrefs(T, U, ["email", "lead_type"]);
    const first = loadColumnPrefs(T, U, edu, defaults);
    expect(first).toContain("applications");
    saveColumnPrefs(T, U, first.filter((k) => k !== "applications"));
    expect(loadColumnPrefs(T, U, edu, defaults)).toEqual(["email", "lead_type"]);
    expect(loadColumnPrefs(T, U, edu, defaults)).toEqual(["email", "lead_type"]);
  });
  it("a user with no saved layout who later hides it keeps it hidden (the first load recorded it)", () => {
    expect(loadColumnPrefs(T, U, edu, defaults)).toEqual(defaults);
    saveColumnPrefs(T, U, ["lead_type", "email"]);
    expect(loadColumnPrefs(T, U, edu, defaults)).toEqual(["lead_type", "email"]);
  });
  it("is not repeated on every load", () => {
    saveColumnPrefs(T, U, ["email", "lead_type"]);
    loadColumnPrefs(T, U, edu, defaults);
    const after = localStorage.getItem(`leads_columns_${T}_${U}`);
    loadColumnPrefs(T, U, edu, defaults);
    expect(localStorage.getItem(`leads_columns_${T}_${U}`)).toBe(after);
  });
  it("another industry's layout is untouched and nothing is written", () => {
    saveColumnPrefs(T, U, ["email", "lead_type"]);
    const before = JSON.stringify(Object.entries(localStorage));
    expect(loadColumnPrefs(T, U, other, ["lead_type"])).toEqual(["email", "lead_type"]);
    expect(JSON.stringify(Object.entries(localStorage))).toBe(before);
  });
  it("each scope (view) has its own layout and marker", () => {
    saveColumnPrefs(T, U, ["email", "lead_type"], "archived");
    saveColumnPrefs(T, U, ["email"]);
    expect(loadColumnPrefs(T, U, edu, defaults, "archived")).toContain("applications");
    expect(loadColumnPrefs(T, U, edu, defaults)).toContain("applications");
  });
});

describe("v2 grid layout (loadGridPrefs)", () => {
  const args = { tenantId: T, userId: U, validKeys: edu, defaultKeys: defaults };
  it("adds the new column once after Stage, keeps pins/labels/widths, and saves", () => {
    saveGridPrefs(T, U, { keys: ["email", "lead_type", "phone"], pins: [], labels: { email: "Mail" }, widths: { email: 300 } });
    const p = loadGridPrefs(args);
    expect(p.keys).toEqual(["email", "lead_type", "applications", "phone"]);
    expect(p.labels).toEqual({ email: "Mail" });
    expect(p.widths).toEqual({ email: 300 });
    expect(JSON.parse(localStorage.getItem(gridPrefsKey(T, U))!).keys).toEqual(["email", "lead_type", "applications", "phone"]);
  });
  it("stays hidden after the user hides it", () => {
    saveGridPrefs(T, U, { keys: ["email", "lead_type"], pins: [], labels: {}, widths: {} });
    const p = loadGridPrefs(args);
    saveGridPrefs(T, U, { ...p, keys: p.keys.filter((k) => k !== "applications") });
    expect(loadGridPrefs(args).keys).toEqual(["email", "lead_type"]);
  });
  it("a user with no layout yet gets the defaults, and hiding it later sticks", () => {
    expect(loadGridPrefs(args).keys).toEqual(defaults);
    saveGridPrefs(T, U, { keys: ["lead_type", "email"], pins: [], labels: {}, widths: {} });
    expect(loadGridPrefs(args).keys).toEqual(["lead_type", "email"]);
  });
  it("another industry's grid layout is untouched", () => {
    saveGridPrefs(T, U, { keys: ["email", "lead_type"], pins: [], labels: {}, widths: {} });
    expect(loadGridPrefs({ ...args, validKeys: other, defaultKeys: ["lead_type"] }).keys).toEqual(["email", "lead_type"]);
    expect(Object.keys(localStorage).some((k) => k.startsWith("leads_columns_introduced"))).toBe(false);
  });
});
