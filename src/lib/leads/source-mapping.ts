// Where a lead came from, expressed in the four profile Source fields (EDGEX-204):
//   intake_source   = Source category      (an option value: "referral", "website", "affiliate" …)
//   intake_medium   = Source channel       ("website_form", "chat", "check_in" …)
//   intake_account  = Source page / account
//   intake_campaign = Campaign
//
// ONE pure function decides the category for a NEW lead (public form submit, other entry points) AND mirrors the one-time
// cleanup migration for OLD leads (supabase/migrations/300_lead_source_four_fields_backfill.sql). A test reads the
// migration's mapping table and compares it with HEAR_ABOUT_CATEGORY_MAP below, so the two can never drift.
//
// Rules it follows: it only FILLS an empty category. A value a person (or an integration) already set is never changed.
// No network, no database.

/** The category value for "came through an affiliate link". Same string the Heard-from filter uses as its affiliate sentinel
 *  (src/lib/filters/heard-from.ts) and what slugifyOption("Affiliate") gives an admin-added option. */
export const AFFILIATE_CATEGORY = "affiliate";

/** The generic category a website form lead gets when nothing better is known (chat already writes the same value). */
export const WEBSITE_CATEGORY = "website";

/** The channel a website form lead gets when the form's attribution gives none. */
export const WEBSITE_FORM_CHANNEL = "website_form";

/**
 * "How did you hear about us?" answer (custom_fields.hear_about) -> category option value.
 * Keys are lower-case. The website writes either the bare answer or "<answer>: <detail>" ("Student referral: Sita"), so an
 * answer matches when it equals the key or starts with "<key>:". Promoter / Branch / Employee have no matching category, so
 * they stay unmapped (the category is left alone) rather than guessed.
 */
export const HEAR_ABOUT_CATEGORY_MAP: ReadonlyArray<readonly [string, string]> = [
  ["student referral", "referral"],
  ["social media", "social_media"],
  ["seminar / event", "trade_show"],
  ["direct / google", "google"],
];

function clean(v: unknown): string {
  return typeof v === "string" ? v.trim() : "";
}

/** The category a "How did you hear about us?" answer maps to, or null when it is blank or unclear. */
export function categoryFromHearAbout(hearAbout: unknown): string | null {
  const h = clean(hearAbout).toLowerCase();
  if (!h) return null;
  for (const [key, category] of HEAR_ABOUT_CATEGORY_MAP) {
    if (h === key || h.startsWith(`${key}:`)) return category;
  }
  return null;
}

/** True when the stored category is empty or only the generic fallback the system used to write ("Website" / "website"). */
export function isGenericCategory(intakeSource: unknown): boolean {
  const s = clean(intakeSource).toLowerCase();
  return s === "" || s === WEBSITE_CATEGORY;
}

export interface CategoryInput {
  /** What the lead already has (body value, form default, existing column). */
  intakeSource?: unknown;
  /** The affiliate ref code (the column, or custom_fields.ref_code). */
  refCode?: unknown;
  /** custom_fields.hear_about. */
  hearAbout?: unknown;
  /** The category to use when nothing else is known; null leaves an empty category empty. */
  fallback?: string | null;
}

/**
 * The category a lead should carry.
 *  1. A real value already there (anything but empty / "website") is KEPT, never overwritten.
 *  2. Otherwise a ref code -> "affiliate".
 *  3. Otherwise a clear hear_about answer -> its category.
 *  4. Otherwise the generic "website" (when asked for via `fallback`), else whatever was there (empty -> null).
 */
export function resolveSourceCategory(input: CategoryInput): string | null {
  const existing = clean(input.intakeSource);
  if (existing && existing.toLowerCase() !== WEBSITE_CATEGORY) return existing;
  if (clean(input.refCode)) return AFFILIATE_CATEGORY;
  const mapped = categoryFromHearAbout(input.hearAbout);
  if (mapped) return mapped;
  if (existing) return WEBSITE_CATEGORY; // "Website" in any case becomes the real option value
  return input.fallback ?? null;
}

export interface SubmitAttributionInput {
  /** The raw submission body (intake_* fields a form or embed may send). */
  body: Record<string, unknown>;
  /** The submission's custom fields (hear_about, ref_code live here for the website forms). */
  customFields: Record<string, unknown> | null | undefined;
  /** The form's configured defaults (form_configs.attribution). */
  attribution: { default_source?: string | null; default_medium?: string | null; default_campaign?: string | null } | null | undefined;
  /** Education tenants get the four fields filled; every other industry keeps its old behaviour. */
  isEducation: boolean;
}

export interface SubmitAttribution {
  intake_source: string | null;
  intake_medium: string | null;
  intake_campaign: string | null;
  intake_account: string | null;
}

const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v : null);

/**
 * The four Source fields for a lead submitted through a public form. Education: category + channel are always filled
 * (website_form / website when nothing better is known; a ref code -> affiliate; a clear hear_about -> its category).
 * Other industries: exactly what the route wrote before ("Website" fallback, no channel default).
 */
export function resolveSubmitAttribution(input: SubmitAttributionInput): SubmitAttribution {
  const { body, customFields, attribution, isEducation } = input;
  const cf = customFields ?? {};
  const account = str(body.intake_account);
  if (!isEducation) {
    return {
      intake_source: str(body.intake_source) ?? "Website",
      intake_medium: str(body.intake_medium),
      intake_campaign: str(body.intake_campaign),
      intake_account: account,
    };
  }
  return {
    intake_source: resolveSourceCategory({
      intakeSource: str(body.intake_source) ?? str(attribution?.default_source),
      refCode: cf.ref_code,
      hearAbout: cf.hear_about,
      fallback: WEBSITE_CATEGORY,
    }),
    intake_medium: str(body.intake_medium) ?? str(attribution?.default_medium) ?? WEBSITE_FORM_CHANNEL,
    intake_campaign: str(body.intake_campaign) ?? str(attribution?.default_campaign),
    intake_account: account,
  };
}
