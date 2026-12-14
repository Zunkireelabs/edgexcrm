// education_consultancy forms have used 9 different custom_fields keys over time for the
// same "preferred study destination" question — see docs/DESTINATION-COLUMN-DISPLAY-FIX-BRIEF.md.
// The real `leads.destinations` column is what the UI reads; these keys are only ever
// present in custom_fields, so any submission using one of them shows a blank Destination
// column unless normalized here at write time.
//
// This module also normalizes field_of_study/degree_level — same class of problem (a form's
// admin-typed option value can carry a flag emoji or off-canon casing/wording), just without
// destinations' history of 9 different key names, so only one canonical + one known legacy key
// is handled for each rather than a full synonym list.
export const DESTINATION_SYNONYM_KEYS = [
  "interested_country",
  "countries",
  "study_destination",
  "dream_destination",
  "preferred_study_destination",
  "country",
  "preferred_destination",
  "matched_destination",
  "select_your_preferred_destination",
] as const;

// Strips leading emoji/pictographic decoration (flags, etc.) some forms' admin-typed
// option values carry — e.g. "🇺🇸 USA" -> "USA". Exported for direct use in tests;
// consumers reach it indirectly through the normalizeX() wrappers below.
//
// \p{Regional_Indicator} is required, not just \p{Extended_Pictographic}: a national flag
// emoji (🇺🇸, 🇬🇧, ...) is a pair of Regional Indicator Symbol codepoints (U+1F1E6-U+1F1FF),
// a distinct Unicode category — Extended_Pictographic alone does NOT match them. Verified:
// this function has been live since 2026-07-29 (PR #311) and never actually stripped a real
// flag, only single-codepoint pictographic emoji (e.g. 🎓) — the exact thing it was built for
// silently didn't work.
export function stripDecoration(raw: string): string {
  // EDGEX-241: flags / emoji are removed ANYWHERE (not only leading) - "India 🇮🇳" and "UK, 🇮🇳 India" carried them mid-string.
  // Variation selectors (U+FE0E/F) and the zero-width joiner go with them; the gaps they leave are collapsed.
  return raw.replace(/[\p{Regional_Indicator}\p{Extended_Pictographic}\u200D\uFE0E\uFE0F]/gu, "").replace(/\s+/g, " ").trim();
}

// Names that legitimately contain " and ": never split these on the word "and".
const NAMES_WITH_AND = ["trinidad and tobago", "bosnia and herzegovina", "antigua and barbuda", "saint kitts and nevis", "st kitts and nevis", "sao tome and principe", "turks and caicos"];

/**
 * EDGEX-241: one stored item can hold a whole list ("UK, 🇮🇳 India, 🇩🇪 Germany"). Splits it into single countries: on , ; / | newline
 * and the word " and " (case-insensitive), never inside a name that legitimately has "and" in it; flags removed.
 * An item that is only a flag / empty gives [].
 */
export function splitDestinationItem(raw: string): string[] {
  // Flags only here: collapsing whitespace first would turn a newline separator into a space.
  const clean = String(raw ?? "").replace(/[\p{Regional_Indicator}\p{Extended_Pictographic}\u200D\uFE0E\uFE0F]/gu, "");
  if (!clean.trim()) return [];
  // Protect "Trinidad and Tobago" etc. with a placeholder so the "and" split skips them.
  let protectedText = clean;
  const keep: string[] = [];
  for (const n of NAMES_WITH_AND) {
    protectedText = protectedText.replace(new RegExp(n.replace(/ /g, "\\s+"), "gi"), (m) => { keep.push(m); return `\u0000${keep.length - 1}\u0000`; });
  }
  return protectedText
    .split(/[,;/|\n\t]+|\s+and\s+/i)
    .map((part) => part.replace(/\u0000(\d+)\u0000/g, (_, i) => keep[Number(i)]).replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

// Deliberately NOT rewritten to a hardcoded "canonical" spelling (e.g. "united states" ->
// "USA"). Destinations/degree levels are each tenant's OWN configurable catalog (Settings ->
// Destination Countries / Study Levels — the `countries`/`study_levels` tables), and different
// tenants spell the same option differently (one tenant's real catalog says "United States",
// not "USA"). A prior version of this function rewrote to a hardcoded abbreviation and it
// silently broke: a lead already correctly holding "United Kingdom" (matching that tenant's
// real catalog) got rewritten to "UK" mid-normalization, which then matched NO checkbox in
// that tenant's actual options list — an already-fine value became an invisible orphan.
// Cleanup here is intentionally limited to what's safe for ANY tenant's spelling: strip
// decoration, and nothing else. Case/whitespace-only duplicates still merge (see the Map-based
// dedup below), keeping whichever spelling was seen first — never inventing a new one.
function cleanValue(raw: string): string | null {
  return stripDecoration(raw) || null;
}

const destinationItems = (raw: readonly string[]): string[] => raw.flatMap((r) => (typeof r === "string" ? splitDestinationItem(r) : []));

// Dedupes case/whitespace-insensitively while preserving the first-seen spelling — so
// ["USA", "usa"] collapses to one entry using whichever spelling appeared first, but never
// substitutes a different spelling than what was actually present.
function dedupePreservingFirstSpelling(values: string[]): string[] {
  const seen = new Map<string, string>(); // lowercased key -> first-seen original spelling
  for (const cleaned of values) {
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (!seen.has(key)) seen.set(key, cleaned);
  }
  return [...seen.values()];
}

// Applies the same cleanup an explicitly-posted `destinations` array skipped before this
// fix — this was previously only reachable via the custom_fields synonym-key fallback, so a
// form using the real `destinations` key directly got zero normalization.
export function normalizeDestinations(raw: string[]): string[] {
  return dedupePreservingFirstSpelling(destinationItems(raw));
}

export function extractDestinationsFromCustomFields(
  customFields: Record<string, unknown> | null | undefined
): string[] {
  if (!customFields) return [];
  const collected: string[] = [];
  for (const key of DESTINATION_SYNONYM_KEYS) {
    const raw = customFields[key];
    const rawValues = Array.isArray(raw)
      ? raw.filter((v): v is string => typeof v === "string")
      : typeof raw === "string"
        ? [raw]
        : [];
    collected.push(...rawValues);
  }
  return dedupePreservingFirstSpelling(destinationItems(collected));
}

// One known legacy custom_fields key per field (the key key-info-section.tsx's display-time
// fallback already scans) — unlike destinations, there's no evidence of a wider synonym
// sprawl for these two, so this stays a single fallback key rather than an invented list.
const FIELD_OF_STUDY_SYNONYM_KEYS = ["field_of_study"] as const;
const DEGREE_LEVEL_SYNONYM_KEYS = ["degree_level", "education_level"] as const;

export function normalizeFieldOfStudy(raw: string | null | undefined): string | null {
  if (!raw) return null;
  return cleanValue(raw);
}

// Same "never rewrite to a hardcoded spelling" rule as destinations — degree_level is also a
// tenant-configurable catalog (`study_levels` table), so a fixed alias map (e.g. "UG" ->
// "Undergraduate") carries the identical risk of drifting from what a given tenant actually
// configured. Strip decoration only; leave the wording exactly as given.
export function normalizeDegreeLevel(raw: string | null | undefined): string | null {
  if (!raw) return null;
  return cleanValue(raw);
}

// Extracts a single value from custom_fields for a single-value (non-array) field, trying
// the canonical key first, then the field's one known legacy key. Used for field_of_study
// and degree_level — both single-select, unlike destinations' multi-value array.
function extractSingleFromCustomFields(
  customFields: Record<string, unknown> | null | undefined,
  keys: readonly string[]
): string | null {
  if (!customFields) return null;
  for (const key of keys) {
    const raw = customFields[key];
    if (typeof raw === "string" && raw.trim()) return raw;
  }
  return null;
}

export function resolveFieldOfStudy(
  explicit: string | null | undefined,
  customFields: Record<string, unknown> | null | undefined
): string | null {
  const raw = explicit || extractSingleFromCustomFields(customFields, FIELD_OF_STUDY_SYNONYM_KEYS);
  return normalizeFieldOfStudy(raw);
}

export function resolveDegreeLevel(
  explicit: string | null | undefined,
  customFields: Record<string, unknown> | null | undefined
): string | null {
  const raw = explicit || extractSingleFromCustomFields(customFields, DEGREE_LEVEL_SYNONYM_KEYS);
  return normalizeDegreeLevel(raw);
}

// ── Catalog matching (case-insensitive) ─────────────────────────────────────────────────────────
//
// A lead's destination is FREE TEXT saved by a form / import / person ("uk", "🇬🇧 UK", " Nepal "), while the pickers
// and the Add Application country list show the tenant's OWN catalog spelling ("UK", "Nepal"). Comparing the two with
// `===` / `.includes()` made a lead holding "uk" match no checkbox: nothing showed as ticked, "UK" couldn't be ticked
// (the picker's dedupe kept the first-seen "uk"), and the Add Application sheet — which keeps only catalog entries
// that EXACTLY equal one of the lead's values — showed an EMPTY Destination list (client report, Manish / Admizz,
// Nov 2026, a lead from the Nepal-UK form).
//
// Rule: match ignoring case, surrounding whitespace and flag/emoji decoration, and ALWAYS answer in the catalog's own
// spelling. A value with no catalog match is kept exactly as given — never rewritten to a hardcoded spelling (that
// broke a tenant once, see cleanValue above), never dropped.

const catalogKey = (s: string): string => stripDecoration(s).trim().toLowerCase();

/** The catalog's own spelling of `value`, or null when the catalog has no entry for it (ignoring case/decoration). */
export function matchToCatalog(value: string, catalog: readonly string[]): string | null {
  const key = catalogKey(value);
  if (!key) return null;
  return catalog.find((c) => catalogKey(c) === key) ?? null;
}

/** Case/decoration-insensitive equality of two destination strings. */
export function sameDestination(a: string, b: string): boolean {
  const ka = catalogKey(a);
  return ka !== "" && ka === catalogKey(b);
}

/**
 * Cleans a lead's destinations and re-spells every one the catalog knows in the CATALOG's spelling; unknown values
 * are kept as cleaned. Deduplicates on the final spelling. With an empty catalog (not loaded / lookup failed) this is
 * exactly normalizeDestinations().
 */
export function canonicalizeDestinations(values: readonly string[], catalog: readonly string[]): string[] {
  if (catalog.length === 0) return normalizeDestinations([...values]);
  // EDGEX-241: the catalog is matched on the WHOLE item first (a tenant catalog name that itself holds a separator wins),
  // and only an item the catalog does not know is split into single countries.
  const items = values.flatMap((v) => {
    const whole = typeof v === "string" ? matchToCatalog(v, catalog) : null;
    return whole ? [whole] : typeof v === "string" ? splitDestinationItem(v) : [];
  });
  // Already single items: dedupe only (re-splitting would break a catalog name that holds a separator).
  return dedupePreservingFirstSpelling(items.map((v) => matchToCatalog(v, catalog) ?? v));
}

/**
 * The countries to offer in the Add Application sheet for a lead: the catalog entries the lead's declared
 * destinations point to (matched ignoring case) — and when NONE of them match, the WHOLE catalog, so a required
 * Destination field can never dead-end on an empty list.
 */
export function countryOptionsForLead(leadDestinations: readonly string[], catalog: readonly string[]): string[] {
  if (leadDestinations.length === 0) return [...catalog];
  const wanted = new Set(leadDestinations.map(catalogKey).filter(Boolean));
  const narrowed = catalog.filter((c) => wanted.has(catalogKey(c)));
  return narrowed.length > 0 ? narrowed : [...catalog];
}
