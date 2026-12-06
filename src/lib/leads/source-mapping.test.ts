import { describe, expect, it } from "vitest";
import {
  AFFILIATE_CATEGORY,
  HEAR_ABOUT_CATEGORY_MAP,
  categoryFromHearAbout,
  isGenericCategory,
  resolveSourceCategory,
  resolveSubmitAttribution,
} from "./source-mapping";
import { DEFAULT_SOURCE_OPTIONS } from "./source-options";

const categoryValues = DEFAULT_SOURCE_OPTIONS.category.map((o) => o.value);

describe("categoryFromHearAbout", () => {
  it.each([
    ["Student referral", "referral"],
    ["Student referral: Sita Rai", "referral"],
    ["  social media  ", "social_media"],
    ["Social media: Instagram", "social_media"],
    ["Seminar / Event", "trade_show"],
    ["Direct / Google", "google"],
  ])("%s -> %s", (answer, category) => {
    expect(categoryFromHearAbout(answer)).toBe(category);
  });

  it.each(["Promoter", "Promoter: Ram", "Branch", "Employee", "a friend", "", "   ", null, undefined, 42])(
    "unclear answer %j stays unmapped",
    (answer) => {
      expect(categoryFromHearAbout(answer)).toBeNull();
    },
  );

  it("does not match a longer word that merely starts like a key", () => {
    expect(categoryFromHearAbout("Social media marketing agency")).toBeNull();
  });

  it("only maps to categories that exist in the default category list", () => {
    for (const [, category] of HEAR_ABOUT_CATEGORY_MAP) expect(categoryValues).toContain(category);
  });
});

describe("resolveSourceCategory", () => {
  it("never overwrites a real value a person chose", () => {
    expect(resolveSourceCategory({ intakeSource: "walk_in", refCode: "ABC", hearAbout: "Social media" })).toBe("walk_in");
    expect(resolveSourceCategory({ intakeSource: "Some Admin Option", refCode: "ABC" })).toBe("Some Admin Option");
  });

  it("a ref code on an empty category gives Affiliate", () => {
    expect(resolveSourceCategory({ refCode: "AFF42" })).toBe(AFFILIATE_CATEGORY);
    expect(resolveSourceCategory({ intakeSource: "", refCode: " AFF42 ", hearAbout: "Social media" })).toBe("affiliate");
  });

  it("the generic website fallback is replaced by a ref code or a clear hear_about", () => {
    expect(resolveSourceCategory({ intakeSource: "Website", refCode: "X" })).toBe("affiliate");
    expect(resolveSourceCategory({ intakeSource: "website", hearAbout: "Student referral: A" })).toBe("referral");
  });

  it("a clear hear_about maps when there is no ref code", () => {
    expect(resolveSourceCategory({ hearAbout: "Direct / Google" })).toBe("google");
  });

  it("unclear answers fall back to website only when asked", () => {
    expect(resolveSourceCategory({ hearAbout: "Promoter: Ram", fallback: "website" })).toBe("website");
    expect(resolveSourceCategory({ hearAbout: "Promoter: Ram" })).toBeNull();
  });

  it("'Website' in any case becomes the option value", () => {
    expect(resolveSourceCategory({ intakeSource: "Website" })).toBe("website");
    expect(resolveSourceCategory({ intakeSource: " WEBSITE " })).toBe("website");
  });

  it("blank refs/answers are ignored", () => {
    expect(resolveSourceCategory({ refCode: "  ", hearAbout: " ", fallback: "website" })).toBe("website");
  });
});

describe("isGenericCategory", () => {
  it("is true for empty and website, false for a real choice", () => {
    expect(isGenericCategory(null)).toBe(true);
    expect(isGenericCategory("Website")).toBe(true);
    expect(isGenericCategory("referral")).toBe(false);
  });
});

describe("resolveSubmitAttribution (public form submit)", () => {
  const edu = { isEducation: true, attribution: null, customFields: {} as Record<string, unknown> };

  it("education: channel defaults to website_form and category to website", () => {
    expect(resolveSubmitAttribution({ ...edu, body: {} })).toEqual({
      intake_source: "website",
      intake_medium: "website_form",
      intake_campaign: null,
      intake_account: null,
    });
  });

  it("education: the form's attribution defaults win over the fallbacks", () => {
    const r = resolveSubmitAttribution({
      ...edu,
      body: {},
      attribution: { default_source: "google", default_medium: "landing_page", default_campaign: "spring" },
    });
    expect(r).toMatchObject({ intake_source: "google", intake_medium: "landing_page", intake_campaign: "spring" });
  });

  it("education: values sent in the body win over the form defaults", () => {
    const r = resolveSubmitAttribution({
      ...edu,
      body: { intake_source: "walk_in", intake_medium: "dashboard", intake_campaign: "c1", intake_account: "Facebook page" },
      attribution: { default_source: "google", default_medium: "x", default_campaign: "y" },
    });
    expect(r).toEqual({ intake_source: "walk_in", intake_medium: "dashboard", intake_campaign: "c1", intake_account: "Facebook page" });
  });

  it("education: a ref code in custom_fields makes the category Affiliate", () => {
    const r = resolveSubmitAttribution({ ...edu, body: {}, customFields: { ref_code: "AFF1" } });
    expect(r.intake_source).toBe("affiliate");
    expect(r.intake_medium).toBe("website_form");
  });

  it("education: a clear hear_about maps to its category, an unclear one gives website", () => {
    expect(resolveSubmitAttribution({ ...edu, body: {}, customFields: { hear_about: "Social media: Instagram" } }).intake_source).toBe("social_media");
    expect(resolveSubmitAttribution({ ...edu, body: {}, customFields: { hear_about: "Promoter: Ram" } }).intake_source).toBe("website");
  });

  it("education: a category the form configured is kept even with a ref code", () => {
    const r = resolveSubmitAttribution({ ...edu, body: {}, customFields: { ref_code: "AFF1" }, attribution: { default_source: "trade_show" } });
    expect(r.intake_source).toBe("trade_show");
  });

  it("other industries keep the old behaviour exactly", () => {
    const r = resolveSubmitAttribution({
      isEducation: false,
      body: {},
      customFields: { ref_code: "AFF1", hear_about: "Social media" },
      attribution: { default_source: "google", default_medium: "m", default_campaign: "c" },
    });
    expect(r).toEqual({ intake_source: "Website", intake_medium: null, intake_campaign: null, intake_account: null });
  });
});
