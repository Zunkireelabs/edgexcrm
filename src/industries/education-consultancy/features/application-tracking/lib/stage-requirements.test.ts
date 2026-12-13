import { describe, it, expect } from "vitest";
import { missingForMove, requiredForMove, requirementsOfStage, hasRequirement, missingMessage, type RequirementStage } from "./stage-requirements";

const st = (id: string, name: string, position: number, terminal_type: string | null = null, slug: string | null = id): RequirementStage => ({ id, name, slug, position, terminal_type });
const STAGES = [
  st("need", "Need to Start", 0), st("short", "Shortlisted", 1), st("docs", "Documents Pending", 2), st("applied", "Applied", 3),
  st("cond", "Conditional Offer", 4), st("uncond", "Unconditional Offer", 5), st("acc", "Offer Accepted", 6), st("visa", "Visa Applied", 7),
  st("vok", "Visa Approved", 8), st("enr", "Enrolled", 9, "won"), st("rej", "Rejected", 10, "lost"),
];
const labels = (m: { label: string }[]) => m.map((i) => i.label);
const EMPTY = {};

describe("one stage", () => {
  it.each([
    ["short", ["Intake"]], ["docs", ["Degree level", "Field of study"]], ["applied", ["Application fee paid"]],
    ["cond", ["Offer letter uploaded"]], ["uncond", ["Offer letter uploaded"]], ["acc", ["Tuition fee"]],
    ["visa", ["Deposit paid"]],
  ])("entering %s needs %j", (id, want) => {
    expect(labels(requirementsOfStage(STAGES.find((s) => s.id === id)))).toEqual(want);
  });
  it("Visa Approved and Enrolled have no checks of their own (the course start date is not a check)", () => {
    expect(requirementsOfStage(STAGES.find((s) => s.id === "vok"))).toEqual([]);
    expect(requirementsOfStage(STAGES.find((s) => s.id === "enr"))).toEqual([]);
  });
  it("a stage it doesn't know has no checks", () => {
    expect(requirementsOfStage(st("x", "Interview", 3))).toEqual([]);
    expect(requirementsOfStage(null)).toEqual([]);
  });
  it("recognises by slug first, then by name", () => {
    expect(labels(requirementsOfStage({ slug: "applied", name: "Whatever" }))).toEqual(["Application fee paid"]);
    expect(labels(requirementsOfStage({ slug: "custom-1", name: "Applied" }))).toEqual(["Application fee paid"]);
    expect(labels(requirementsOfStage({ slug: "Conditional-Offer", name: "x" }))).toEqual(["Offer letter uploaded"]);
    expect(requirementsOfStage({ slug: "custom-1", name: "Misc" })).toEqual([]);
  });
});

describe("moving forward", () => {
  it("the next stage needs its own items", () => {
    expect(labels(missingForMove(EMPTY, STAGES, "docs", "applied"))).toEqual(["Application fee paid"]);
  });
  it("items add up when jumping ahead, in stage order, without repeats", () => {
    expect(labels(missingForMove(EMPTY, STAGES, "need", "cond"))).toEqual(["Intake", "Degree level", "Field of study", "Application fee paid", "Offer letter uploaded"]);
    expect(labels(requiredForMove(STAGES, "cond", "uncond"))).toEqual(["Offer letter uploaded"]);
    expect(labels(requiredForMove(STAGES, "need", "enr"))).toHaveLength(7);
  });
  it("done items are not missing", () => {
    const v = { intake_term: "Sep 2027", degree_level: "Master", field_of_study: "IT", application_fee_paid: true };
    expect(missingForMove(v, STAGES, "need", "applied")).toEqual([]);
    expect(labels(missingForMove({ ...v, application_fee_paid: false }, STAGES, "need", "applied"))).toEqual(["Application fee paid"]);
  });
  it("blank text, null and false count as missing; a tuition fee of 0 is filled in", () => {
    expect(hasRequirement({ intake_term: "  " }, { field: "intake_term" })).toBe(false);
    expect(hasRequirement({ intake_term: null }, { field: "intake_term" })).toBe(false);
    expect(hasRequirement({ deposit_paid: false }, { field: "deposit_paid" })).toBe(false);
    expect(hasRequirement({ tuition_fee: 0 }, { field: "tuition_fee" })).toBe(true);
    expect(hasRequirement({ tuition_fee: null }, { field: "tuition_fee" })).toBe(false);
  });
});

describe("never checked", () => {
  it("going back", () => {
    expect(missingForMove(EMPTY, STAGES, "visa", "short")).toEqual([]);
    expect(missingForMove(EMPTY, STAGES, "applied", "need")).toEqual([]);
  });
  it("an ended (lost) stage", () => {
    expect(missingForMove(EMPTY, STAGES, "need", "rej")).toEqual([]);
  });
  it("reopening from an ended stage to an earlier one", () => {
    expect(missingForMove(EMPTY, STAGES, "rej", "short")).toEqual([]);
  });
  it("the same stage, or a stage that isn't in the list", () => {
    expect(missingForMove(EMPTY, STAGES, "applied", "applied")).toEqual([]);
    expect(missingForMove(EMPTY, STAGES, "applied", "nope")).toEqual([]);
    expect(missingForMove(EMPTY, STAGES, "nope", "enr")).toEqual([]);
  });
  it("a pipeline with no recognised stages", () => {
    const other = [st("a", "Lead", 0), st("b", "Call", 1), st("c", "Meeting", 2)];
    expect(missingForMove(EMPTY, other, "a", "c")).toEqual([]);
  });
  it("a lost stage in between never adds checks", () => {
    const odd = [st("a", "Need to Start", 0), st("r", "Rejected", 1, "lost"), st("b", "Applied", 2)];
    expect(labels(missingForMove(EMPTY, odd, "a", "b"))).toEqual(["Application fee paid"]);
  });
});

describe("message", () => {
  it("names the stage and what is missing", () => {
    expect(missingMessage("Applied", missingForMove(EMPTY, STAGES, "docs", "applied"))).toBe("Still needed before Applied: Application fee paid");
  });
});
