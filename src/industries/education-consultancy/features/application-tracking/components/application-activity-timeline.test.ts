import { describe, it, expect } from "vitest";
import { getDescription, isHiddenUpdate } from "./application-activity-timeline";
import type { LeadActivity } from "@/lib/supabase/queries";

const row = (action: string, changes: LeadActivity["changes"]): LeadActivity =>
  ({ id: "1", action, entity_type: "application", changes, user_id: null, created_at: "2026-12-09T00:00:00Z" }) as LeadActivity;

describe("getDescription: offer type is never named in Activity (EDGEX-230); the Applied date is (EDGEX-233)", () => {
  const patch = { old: {}, new: { status: "applied" } };
  it("a stage move that carried an offer_follow reads as a plain stage move (data stays in the audit row)", () => {
    for (const follow of [{ old: null, new: "conditional" }, { old: "conditional", new: "unconditional" }, { old: "conditional", new: null }]) {
      expect(getDescription(row("application.stage_changed", { patch, offer_follow: follow }), {})).toBe('Stage changed to "applied"');
    }
  });
  it("an explicit offer_type edit (e.g. an Undo restore) has no 'Updated offer type' row", () => {
    expect(getDescription(row("application.updated", { patch: { old: {}, new: { offer_type: "conditional" } } }), {})).toBe("Application updated");
    expect(getDescription(row("application.updated", { patch: { old: {}, new: { offer_type: null, notes: "x" } } }), {})).toBe("Updated notes");
    expect(getDescription(row("application.updated", { patch: { old: {}, new: { offer_type: null, notes: "x", agent_id: "a" } } }), {})).toBe("Updated 2 fields");
  });
  it("EDGEX-233: says the Applied date was filled in, as 'Dec 9' (no timezone shift)", () => {
    expect(getDescription(row("application.stage_changed", { patch, applied_follow: { old: null, new: "2026-12-09" } }), {})).toBe(
      'Stage changed to "applied" · Applied date set to Dec 9',
    );
    expect(getDescription(row("application.stage_changed", { patch, offer_follow: { old: "conditional", new: null }, applied_follow: { old: null, new: "2026-01-02" } }), {})).toBe(
      'Stage changed to "applied" · Applied date set to Jan 2',
    );
  });
  it("a plain stage move reads as before", () => {
    expect(getDescription(row("application.stage_changed", { patch }), {})).toBe('Stage changed to "applied"');
    expect(getDescription(row("application.stage_changed", {}), {})).toBe("Stage changed");
  });
});

describe("isHiddenUpdate: an update row that only changed the hidden offer_type is not rendered (EDGEX-230)", () => {
  const upd = (nu: Record<string, unknown>) => row("application.updated", { patch: { old: {}, new: nu } });
  it("only offer_type (with or without updated_at) -> hidden", () => {
    expect(isHiddenUpdate(upd({ offer_type: "conditional" }))).toBe(true);
    expect(isHiddenUpdate(upd({ offer_type: null, updated_at: "x" }))).toBe(true);
  });
  it("any other field alongside, other actions, or an empty patch -> shown", () => {
    expect(isHiddenUpdate(upd({ offer_type: null, notes: "x" }))).toBe(false);
    expect(isHiddenUpdate(upd({ notes: "x" }))).toBe(false);
    expect(isHiddenUpdate(upd({}))).toBe(false);
    expect(isHiddenUpdate(row("application.updated", {}))).toBe(false);
    expect(isHiddenUpdate(row("application.stage_changed", { patch: { old: {}, new: { offer_type: "x" } } }))).toBe(false);
  });
});
