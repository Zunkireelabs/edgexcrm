import { describe, expect, it } from "vitest";
import { canUndo, resultText } from "./history";

const done = { status: "completed", added_count: 2837, rows_deleted_at: null };

describe("a past import", () => {
  it("says its result in plain words", () => {
    expect(resultText(done)).toBe("2,837 added");
    expect(resultText({ ...done, status: "running" })).toBe("Importing…");
    expect(resultText({ ...done, status: "failed", added_count: 400 })).toBe("Stopped, 400 added");
    expect(resultText({ ...done, status: "undone" })).toBe("Undone");
  });

  it("offers no Undo once its rows are deleted after 30 days", () => {
    expect(canUndo(done)).toBe(true);
    expect(canUndo({ ...done, rows_deleted_at: "2027-02-01T00:00:00Z" })).toBe(false);
    expect(canUndo({ ...done, status: "running" })).toBe(false);
    expect(canUndo({ ...done, added_count: 0 })).toBe(false);
  });
});
