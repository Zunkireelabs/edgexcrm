import { describe, it, expect } from "vitest";
import { applicationFeed } from "./application-feed";
import type { LeadActivity } from "@/lib/supabase/queries";

const act = (id: string, action: string, changes: LeadActivity["changes"], at: string): LeadActivity =>
  ({ id, action, changes, created_at: at, user_id: "u1", entity_type: "application", entity_id: "a1" }) as unknown as LeadActivity;

describe("applicationFeed (EDGEX-230)", () => {
  it("drops an update row whose only change is the hidden offer_type (an Undo restore); keeps the stage move and other updates", () => {
    const feed = applicationFeed(
      [
        act("1", "application.stage_changed", { patch: { old: {}, new: { status: "applied" } }, offer_follow: { old: "conditional", new: null } }, "2026-12-09T10:00:00Z"),
        act("2", "application.updated", { patch: { old: {}, new: { offer_type: "conditional" } } }, "2026-12-09T10:00:01Z"),
        act("3", "application.updated", { patch: { old: {}, new: { notes: "x" } } }, "2026-12-09T10:00:02Z"),
      ],
      {}, { u1: "a@b.c" },
    );
    expect(feed.map((f) => f.id)).toEqual(["3", "1"]);
    expect(feed.find((f) => f.id === "1")!.verb).toBe('Stage changed to "applied"');
    expect(feed.find((f) => f.id === "3")!.verb).toBe("Updated notes");
  });
});
