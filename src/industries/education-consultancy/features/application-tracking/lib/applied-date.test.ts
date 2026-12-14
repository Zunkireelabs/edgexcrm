import { describe, it, expect } from "vitest";
import { appliedDateForStage, submitStagePosition, todayInTz, type AppliedStageLike } from "./applied-date";

const st = (name: string, position: number, extra: Partial<AppliedStageLike> = {}): AppliedStageLike => ({ name, slug: name.toLowerCase().replace(/\s+/g, "_"), position, ...extra });
const marked = [st("New", 1), st("Docs", 2), st("Filed", 3, { is_submit_stage: true }), st("Offer", 4), st("Enrolled", 5, { terminal_type: "won" })];
const byName = [st("Lead", 1), st("Shortlisted", 2), st("Application Submitted", 3), st("Offer", 4), st("Rejected", 5, { is_terminal: true })];
const T = "2026-12-09";

describe("appliedDateForStage", () => {
  it("sets today when the move reaches the marked submit stage", () => expect(appliedDateForStage(marked[2], marked, null, T)).toBe(T));
  it("sets today when the move skips past it", () => expect(appliedDateForStage(marked[3], marked, null, T)).toBe(T));
  it("does nothing before the submit stage", () => expect(appliedDateForStage(marked[1], marked, null, T)).toBeUndefined());
  it("never on a terminal stage", () => {
    expect(appliedDateForStage(marked[4], marked, null, T)).toBeUndefined();
    expect(appliedDateForStage(byName[4], byName, null, T)).toBeUndefined();
  });
  it("never overwrites an existing date", () => expect(appliedDateForStage(marked[3], marked, "2026-01-02", T)).toBeUndefined());
  it("falls back to the stage named submitted / applied when none is marked", () => {
    expect(appliedDateForStage(byName[2], byName, null, T)).toBe(T);
    expect(appliedDateForStage(byName[1], byName, null, T)).toBeUndefined();
    expect(submitStagePosition([st("Lead", 1), st("Applied", 2)])).toBe(2);
    expect(submitStagePosition([st("Lead", 1), st("Submitted", 2)])).toBe(2);
  });
  it("a marked stage wins over a name match", () => expect(submitStagePosition([st("Applied", 1), st("Filed", 3, { is_submit_stage: true })])).toBe(3));
  it("no submit stage and no name match = nothing", () => {
    const none = [st("A", 1), st("B", 2)];
    expect(submitStagePosition(none)).toBeNull();
    expect(appliedDateForStage(none[1], none, null, T)).toBeUndefined();
  });
  it("no stage = nothing", () => expect(appliedDateForStage(null, marked, null, T)).toBeUndefined());
});

describe("todayInTz", () => {
  it("counts the day in the tenant timezone, not UTC", () => {
    const now = new Date("2026-12-08T20:30:00Z"); // 02:15 on the 9th in Nepal
    expect(todayInTz("Asia/Kathmandu", now)).toBe("2026-12-09");
    expect(todayInTz("UTC", now)).toBe("2026-12-08");
  });
});
