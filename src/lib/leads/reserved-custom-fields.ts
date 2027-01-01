import { getFeatureAccess } from "@/industries/_loader";
import { HIDDEN_CUSTOM_KEYS } from "@/lib/leads/hidden-custom-fields";
import { FEATURES } from "@/industries/_registry";

// Custom-field keys that have their own dedicated UI or have been promoted to
// first-class columns (migration 087). Must NOT leak into the generic
// "Additional Details" renderer — they would either duplicate the dedicated UI
// or render stale pre-backfill values.
const PROMOTED_KEYS = new Set([
  "nationality",
  "source_category",
  "source_channel",
  "source_page",
  "program_level",
  "program_category",
  "interested_country",
  "campaign",
  // form-submission keys — have dedicated UI in the (universal) Lead Source panel
  "source",
  "ref_code",
  // NOTE: "hear_about" deliberately NOT reserved — no dedicated panel exists
  // for it, so it must stay in the generic Additional Info list to remain
  // visible at all.
]);

// Keys whose only dedicated UI is StudyInterestPanel, which is
// education_consultancy-only (see key-info-section.tsx). Reserving these for
// every industry would hide the data with nowhere else to show it, so they're
// only reserved when the lead actually belongs to that industry.
// "destination"/"degree_level" added after a real duplicate-display bug: a
// lead's loose custom_fields can carry these exact keys (e.g. from a direct
// API write or older form) alongside the real `destinations`/`degree_level`
// columns, showing the same information twice — once correctly in Details,
// once stale in the generic Additional Details list.
const EDUCATION_ONLY_PROMOTED_KEYS = new Set([
  "field_of_study",
  "education_level",
  "countries",
  "destination",
  "degree_level",
]);

// Keys whose only dedicated UI is the InvestorProfileCard (see
// src/industries/real-estate/features/investors), shown for any tenant whose
// industry has the Offerings feature (real_estate, home_moving). Reserved
// only for those tenants so they don't leak into the generic "Additional
// Details" list where a dedicated editor already shows them; for every other
// industry these are ordinary custom fields (no behavior change).
const OFFERINGS_ONLY_PROMOTED_KEYS = new Set([
  "investor_type",
  "accreditation_status",
  "kyc_status",
  "entity_name",
  "target_check_size",
  "preferred_asset_class",
]);

export function isReservedCustomField(key: string, industryId?: string | null): boolean {
  if (HIDDEN_CUSTOM_KEYS.has(key) || key === "itinerary" || key.startsWith("trip_") || PROMOTED_KEYS.has(key)) return true;
  if (industryId === "education_consultancy" && EDUCATION_ONLY_PROMOTED_KEYS.has(key)) return true;
  return getFeatureAccess(industryId, FEATURES.OFFERINGS) && OFFERINGS_ONLY_PROMOTED_KEYS.has(key);
}
