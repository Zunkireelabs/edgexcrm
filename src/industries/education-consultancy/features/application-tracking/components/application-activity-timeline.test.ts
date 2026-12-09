import { describe, it, expect } from "vitest";
import { getDescription } from "./application-activity-timeline";
import type { LeadActivity } from "@/lib/supabase/queries";

const row = (action: string, changes: LeadActivity["changes"]): LeadActivity =>
  ({ id: "1", action, entity_type: "application", changes, user_id: null, created_at: "2026-12-09T00:00:00Z" }) as LeadActivity;

describe("getDescription: stage moves that carried an offer type change (EDGEX-230)", () => {
  const patch = { old: {}, new: { status: "applied" } };
  it("says the offer type was set", () => {
    expect(getDescription(row("application.stage_changed", { patch, offer_follow: { old: null, new: "conditional" } }), {})).toBe(
      'Stage changed to "applied" · Offer type set to Conditional',
    );
    expect(getDescription(row("application.stage_changed", { patch, offer_follow: { old: "conditional", new: "unconditional" } }), {})).toBe(
      'Stage changed to "applied" · Offer type set to Unconditional',
    );
  });
  it("says the offer type was cleared", () => {
    expect(getDescription(row("application.stage_changed", { patch, offer_follow: { old: "conditional", new: null } }), {})).toBe(
      'Stage changed to "applied" · Offer type cleared',
    );
  });
  it("a plain stage move reads as before", () => {
    expect(getDescription(row("application.stage_changed", { patch }), {})).toBe('Stage changed to "applied"');
    expect(getDescription(row("application.stage_changed", {}), {})).toBe("Stage changed");
  });
});
