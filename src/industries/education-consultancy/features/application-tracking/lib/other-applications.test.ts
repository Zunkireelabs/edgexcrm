// EDGEX-234: "Other applications": shape, order and wording (pure helpers).
import { describe, it, expect } from "vitest";
import { firstNameOf, orderOtherApplications, otherApplicationsNotice, toOtherApplication, type OtherApplication } from "./other-applications";

const app = (id: string, position: number, terminal_type: "won" | "lost" | null, created_at: string): OtherApplication => ({
  id, university_name: id, program_name: "MSc", intake_term: null, countries: [], assigned_to: null, created_at,
  stage: { id: `st-${id}`, name: "Stage", color: "#266df0", position, terminal_type },
});

describe("orderOtherApplications", () => {
  it("active first by stage position then newest; ended last, newest first", () => {
    const rows = [
      app("lost-old", 5, "lost", "2026-01-01"), app("late", 3, null, "2026-02-01"), app("early-old", 1, null, "2026-01-01"),
      app("early-new", 1, null, "2026-03-01"), app("won", 4, "won", "2026-04-01"),
    ];
    expect(orderOtherApplications(rows).map((r) => r.id)).toEqual(["early-new", "early-old", "late", "won", "lost-old"]);
  });
  it("does not change the list it was given", () => {
    const rows = [app("b", 2, null, "2026-01-01"), app("a", 1, null, "2026-01-01")];
    orderOtherApplications(rows);
    expect(rows.map((r) => r.id)).toEqual(["b", "a"]);
  });
});

describe("otherApplicationsNotice", () => {
  it("singular and plural, with the active / ended counts", () => {
    expect(otherApplicationsNotice([app("a", 1, null, "x")], "Asha")).toEqual({
      none: false, title: "Asha has 1 other application", line: "1 active. Check them before you move this one.",
    });
    const two = otherApplicationsNotice([app("a", 1, null, "x"), app("b", 2, "lost", "x")], "Asha");
    expect(two.title).toBe("Asha has 2 other applications");
    expect(two.line).toBe("1 active · 1 ended. Check them before you move this one.");
  });
  it("leaves out a part that is 0", () => {
    expect(otherApplicationsNotice([app("a", 1, "lost", "x"), app("b", 2, "won", "x")], "Asha").line).toBe("2 ended. Check them before you move this one.");
  });
  it("falls back to 'This student' without a first name", () => {
    expect(otherApplicationsNotice([app("a", 1, null, "x")], null).title).toBe("This student has 1 other application");
  });
  it("the quiet 'only application' wording for none", () => {
    expect(otherApplicationsNotice([], "Asha")).toEqual({ none: true, title: "This is Asha's only application", line: "New applications for Asha will show here." });
    expect(otherApplicationsNotice([], null).title).toBe("This is the student's only application");
  });
});

describe("firstNameOf / toOtherApplication", () => {
  it("first word of the name, null when empty", () => {
    expect(firstNameOf("  Asha  Karki")).toBe("Asha");
    expect(firstNameOf("")).toBeNull();
    expect(firstNameOf(null)).toBeNull();
  });
  it("reads an API row with its embedded stage, and tolerates a missing stage / countries", () => {
    const a = toOtherApplication({ id: "1", university_name: "U", program_name: "P", countries: ["UK"], assigned_to: "u1", created_at: "2026", application_stages: { id: "s", name: "Applied", color: "#000", position: 2, terminal_type: null } });
    expect(a.stage).toEqual({ id: "s", name: "Applied", color: "#000", position: 2, terminal_type: null });
    expect(a.countries).toEqual(["UK"]);
    const b = toOtherApplication({ id: "2", university_name: "U", program_name: "P" });
    expect(b.stage).toBeNull();
    expect(b.countries).toEqual([]);
  });
});
