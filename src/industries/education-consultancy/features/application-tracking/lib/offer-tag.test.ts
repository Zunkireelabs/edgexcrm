import { describe, it, expect } from "vitest";
import { offerKindOfStage, offerTagState, offerTypeForStageMove, checkOfferTitle } from "./offer-tag";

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

describe("offerTagState", () => {
  it("none when offer_type is empty, whatever the stage", () => {
    expect(offerTagState(null, applied, all)).toBe("none");
    expect(offerTagState(undefined, cond, all)).toBe("none");
  });
  it("hidden when the offer stage matches the offer type", () => {
    expect(offerTagState("conditional", cond, all)).toBe("hidden");
    expect(offerTagState("unconditional", uncond, all)).toBe("hidden");
  });
  it("check when an offer stage holds the other kind", () => {
    expect(offerTagState("unconditional", cond, all)).toBe("check");
    expect(offerTagState("conditional", uncond, all)).toBe("check");
  });
  it("check before the first offer stage (the East London card)", () => {
    expect(offerTagState("conditional", applied, all)).toBe("check");
    expect(offerTagState("unconditional", shortlisted, all)).toBe("check");
  });
  it("show after the offer stages", () => {
    expect(offerTagState("conditional", deposit, all)).toBe("show");
  });
  it("show on terminal stages, even one positioned before the offers", () => {
    expect(offerTagState("conditional", enrolled, all)).toBe("show");
    expect(offerTagState("conditional", rejected, all)).toBe("show");
    const earlyLost = mk("withdrawn", "Withdrawn", 0, "lost");
    expect(offerTagState("conditional", earlyLost, [earlyLost, ...all])).toBe("show");
  });
  it("show when the pipeline has no offer stage, or the stage is unknown", () => {
    const plain = [applied, shortlisted, deposit];
    expect(offerTagState("conditional", applied, plain)).toBe("show");
    expect(offerTagState("conditional", null, all)).toBe("show");
    expect(offerTagState("conditional", applied, [])).toBe("show");
  });
  it("judges a stage against its own pipeline only", () => {
    const other = [mk("applied", "Applied", 1, null, "p2"), mk("deposit", "Deposit", 2, null, "p2")];
    expect(offerTagState("conditional", other[0], [...all, ...other])).toBe("show");
  });
  it("a renamed offer stage still counts via its slug", () => {
    const renamed = mk("conditional_offer", "Offer (cond.)", 3);
    expect(offerTagState("conditional", renamed, [applied, renamed])).toBe("hidden");
    expect(offerTagState("conditional", applied, [applied, renamed])).toBe("check");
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

describe("checkOfferTitle", () => {
  it("fills in the kind and the stage", () => {
    expect(checkOfferTitle("conditional", "Applied")).toBe(
      "Offer type says Conditional, but this application is in Applied. Move it to the right stage or clear the offer type.",
    );
  });
});
