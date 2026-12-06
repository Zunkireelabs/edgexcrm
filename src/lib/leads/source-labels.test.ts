import { describe, expect, it } from "vitest";
import { mergeSourceOptions, sourceDisplayLabel, sourceLabelMaps } from "./source-options";

const maps = sourceLabelMaps({
  category: mergeSourceOptions("category"),
  channel: mergeSourceOptions("channel"),
  account: mergeSourceOptions("account", [{ value: "fb_2", label: "Facebook Page #2" }]),
});

describe("sourceDisplayLabel", () => {
  it("uses the option label", () => {
    expect(sourceDisplayLabel("category", "trade_show", maps)).toBe("Seminar / Event");
    expect(sourceDisplayLabel("category", "website", maps)).toBe("Website");
    expect(sourceDisplayLabel("category", "affiliate", maps)).toBe("Affiliate");
    expect(sourceDisplayLabel("channel", "website_form", maps)).toBe("Website form");
    expect(sourceDisplayLabel("account", "fb_2", maps)).toBe("Facebook Page #2");
  });
  it("matches regardless of case (legacy 'Website')", () => {
    expect(sourceDisplayLabel("category", "Website", maps)).toBe("Website");
  });
  it("humanizes an unknown slug; shows free-text accounts as typed; empty -> ''", () => {
    expect(sourceDisplayLabel("category", "some_new_thing", maps)).toBe("Some New Thing");
    expect(sourceDisplayLabel("account", "my_page", maps)).toBe("my_page");
    expect(sourceDisplayLabel("category", null, maps)).toBe("");
    expect(sourceDisplayLabel("category", "  ", maps)).toBe("");
  });
  it("works before the option lists have loaded", () => {
    expect(sourceDisplayLabel("category", "social_media")).toBe("Social Media");
  });
});
