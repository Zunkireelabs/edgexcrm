import { describe, it, expect } from "vitest";
import { stageReachedDates } from "./stage-dates";
import type { LeadActivity } from "@/lib/supabase/queries";

const move = (stageId: unknown, at: unknown, action = "application.stage_changed"): LeadActivity =>
  ({ id: Math.random().toString(), action, entity_type: "application", user_id: null, created_at: at, changes: { patch: { old: {}, new: { stage_id: stageId, status: "x" } } } }) as unknown as LeadActivity;

describe("stageReachedDates", () => {
  it("empty timeline -> no dates", () => {
    expect(stageReachedDates([])).toEqual({});
  });
  it("maps each new stage id to the move's date", () => {
    expect(stageReachedDates([move("s2", "2026-07-03T10:00:00Z"), move("s3", "2026-07-13T10:00:00Z")])).toEqual({
      s2: "2026-07-03T10:00:00Z", s3: "2026-07-13T10:00:00Z",
    });
  });
  it("keeps the LATEST move per stage, whatever the array order", () => {
    const a = [move("s2", "2026-07-03T10:00:00Z"), move("s2", "2026-08-01T10:00:00Z"), move("s2", "2026-07-20T10:00:00Z")];
    expect(stageReachedDates(a).s2).toBe("2026-08-01T10:00:00Z");
    expect(stageReachedDates([...a].reverse()).s2).toBe("2026-08-01T10:00:00Z");
  });
  it("ignores other actions, created rows and unknown shapes", () => {
    const rows = [
      move("s2", "2026-07-03T10:00:00Z", "application.updated"),
      { id: "c", action: "application.created", entity_type: "application", user_id: null, created_at: "2026-06-29T10:00:00Z", changes: {} },
      { id: "n", action: "application.stage_changed", entity_type: "application", user_id: null, created_at: "2026-07-03T10:00:00Z", changes: null },
      { id: "p", action: "application.stage_changed", entity_type: "application", user_id: null, created_at: "2026-07-03T10:00:00Z", changes: { patch: null } },
    ] as unknown as LeadActivity[];
    expect(stageReachedDates(rows)).toEqual({});
  });
  it("skips non-string / empty stage ids and bad dates", () => {
    expect(stageReachedDates([move(42, "2026-07-03T10:00:00Z"), move("", "2026-07-03T10:00:00Z"), move("s2", "not a date"), move("s3", undefined)])).toEqual({});
  });
  it("a bad date never replaces a good one", () => {
    expect(stageReachedDates([move("s2", "2026-07-03T10:00:00Z"), move("s2", "garbage")])).toEqual({ s2: "2026-07-03T10:00:00Z" });
  });
  it("unknown stage ids are simply carried (the component only looks up its own stages)", () => {
    expect(stageReachedDates([move("not-in-pipeline", "2026-07-03T10:00:00Z")])).toEqual({ "not-in-pipeline": "2026-07-03T10:00:00Z" });
  });
});
