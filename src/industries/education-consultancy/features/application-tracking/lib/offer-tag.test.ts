import { describe, it, expect } from "vitest";
import { offerKindOfStage, offerTypeForStageMove } from "./offer-tag";

const mk = (slug: string | null, name: string, position: number, terminal_type: string | null = null, pipeline_id = "p1") => ({
  id: `${pipeline_id}-${position}`,
  slug,
  name,
  position,
  terminal_type,
  pipeline_id,
});
const applied = mk("applied", "Applied", 1);
const shortlisted = mk("shortlisted", "Shortlisted", 2);
const cond = mk("conditional_offer", "Conditional Offer", 3);
const uncond = mk("unconditional_offer", "Unconditional Offer", 4);
const deposit = mk("deposit", "Deposit", 5);
const enrolled = mk("enrolled", "Enrolled", 6, "won");
const rejected = mk("rejected", "Rejected", 7, "lost");
const all = [applied, shortlisted, cond, uncond, deposit, enrolled, rejected];

describe("offerKindOfStage", () => {
  it("matches the slug first", () => {
    expect(offerKindOfStage({ slug: "conditional_offer", name: "Whatever" })).toBe("conditional");
    expect(offerKindOfStage({ slug: "unconditional_offer", name: "Whatever" })).toBe("unconditional");
  });
  it("falls back to the name (trim + lowercase) when the slug is renamed or empty", () => {
    expect(offerKindOfStage({ slug: "c1", name: "  Conditional Offer " })).toBe("conditional");
    expect(offerKindOfStage({ slug: null, name: "UNCONDITIONAL OFFER" })).toBe("unconditional");
  });
  it("is null for other stages and for no stage", () => {
    expect(offerKindOfStage(applied)).toBeNull();
    expect(offerKindOfStage(null)).toBeNull();
    expect(offerKindOfStage({ slug: "offer", name: "Offer received" })).toBeNull();
  });
});

describe("offerTypeForStageMove", () => {
  it("offer stage sets the kind", () => {
    expect(offerTypeForStageMove(cond, all)).toBe("conditional");
    expect(offerTypeForStageMove(uncond, all)).toBe("unconditional");
  });
  it("a stage before the offers clears it", () => {
    expect(offerTypeForStageMove(applied, all)).toBeNull();
  });
  it("later, terminal, or no-offer pipelines leave it unchanged (undefined)", () => {
    expect(offerTypeForStageMove(deposit, all)).toBeUndefined();
    expect(offerTypeForStageMove(rejected, all)).toBeUndefined();
    expect(offerTypeForStageMove(applied, [applied, deposit])).toBeUndefined();
    expect(offerTypeForStageMove(null, all)).toBeUndefined();
  });
});
