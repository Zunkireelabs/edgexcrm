// EDGEX-216 item 4: the stage-move rules (next stage, menu order, when to check first).
import { describe, it, expect } from "vitest";
import { confirmBody, confirmKind, menuStages, nextStage } from "./stage-move";

type S = { id: string; name: string; position: number; terminal_type: "won" | "lost" | null };
const st = (id: string, position: number, terminal_type: S["terminal_type"] = null): S => ({ id, name: id, position, terminal_type });
// A real-looking pipeline: lost ones are not always last by position.
const STAGES: S[] = [
  st("start", 0), st("short", 1), st("docs", 2), st("rejected", 3, "lost"), st("applied", 4), st("enrolled", 5, "won"), st("withdrawn", 6, "lost"),
];

describe("nextStage", () => {
  it("is the next not-ended stage by position (skips an ended one in between)", () => {
    expect(nextStage(STAGES, "start")?.id).toBe("short");
    expect(nextStage(STAGES, "docs")?.id).toBe("applied");
  });
  it("none after the last open stage, none from an ended stage, none for an unknown id", () => {
    expect(nextStage(STAGES, "applied")).toBeNull();
    expect(nextStage(STAGES, "rejected")).toBeNull();
    expect(nextStage(STAGES, "enrolled")).toBeNull();
    expect(nextStage(STAGES, "nope")).toBeNull();
  });
});

describe("menuStages", () => {
  it("lists every stage by position, with Rejected / Withdrawn at the bottom; Enrolled stays in the normal list", () => {
    const { main, ended } = menuStages([...STAGES].reverse());
    expect(main.map((s) => s.id)).toEqual(["start", "short", "docs", "applied", "enrolled"]);
    expect(ended.map((s) => s.id)).toEqual(["rejected", "withdrawn"]);
  });
});

describe("confirmKind", () => {
  it("the normal next step needs no check", () => {
    expect(confirmKind(STAGES, "start", "short")).toBeNull();
    expect(confirmKind(STAGES, "docs", "applied")).toBeNull(); // the ended stage in between doesn't count as a skip
  });
  it("ended stages, skips and any step back are checked first", () => {
    expect(confirmKind(STAGES, "start", "rejected")).toBe("end");
    expect(confirmKind(STAGES, "start", "withdrawn")).toBe("end");
    expect(confirmKind(STAGES, "applied", "enrolled")).toBe("won");
    expect(confirmKind(STAGES, "start", "docs")).toBe("skip");
    expect(confirmKind(STAGES, "docs", "short")).toBe("back");
    expect(confirmKind(STAGES, "rejected", "docs")).toBe("back"); // re-opening an ended application
  });
  it("the current stage is never a move", () => {
    expect(confirmKind(STAGES, "docs", "docs")).toBeNull();
  });
});

describe("confirmBody", () => {
  it("says what the move does", () => {
    expect(confirmBody("end", "Docs", "Rejected")).toBe("This ends the application. You can move it back later.");
    expect(confirmBody("skip", "Start", "Docs")).toBe("This skips from Start to Docs.");
    expect(confirmBody("back", "Docs", "Start")).toBe("This goes back from Docs to Start.");
    expect(confirmBody("won", "Applied", "Enrolled")).toBe("This marks the application as Enrolled. You can move it back later.");
  });
});
