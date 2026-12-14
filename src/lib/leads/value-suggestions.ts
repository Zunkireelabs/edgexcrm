// EDGEX-229: "suggestions as you type" from values already in the tenant's leads (City, Country, School / college).
// Served by GET /api/v1/leads?suggest=<field>[&suggest_q=…] (an early-return branch of the list route, so it reuses
// the list's own visibility: own / branch / shared pool / pipeline access / deleted / converted).
//
// SAMPLE CAP (lead decision, 2026-12-08): values are read from the MOST RECENT 5,000 visible leads per column, not
// all of them. There is no GROUP BY path without a DB change (PostgREST aggregates aren't used here and
// lead_aggregates() has no city / institution dimension), and reading every row of a 16k-lead tenant into Node per
// field is unbounded. Within the sample the values are ordered by how often they occur, so the most-used come first.
// No counts are returned: a number from a sample would sit next to the filter's exact counts and quietly disagree.
// Exact counts belong to a future GROUP BY RPC (its own ticket).

/** Field key → the leads column(s) its suggestions come from. The ONLY way a column name reaches a query. */
export const LEAD_SUGGEST_FIELDS = {
  city: ["city"],
  country: ["country"],
  // Location filters City OR Country, so it suggests from both.
  location: ["city", "country"],
  see_institution: ["see_institution"],
  plus_two_institution: ["plus_two_institution"],
  bachelor_institution: ["bachelor_institution"],
  masters_institution: ["masters_institution"],
} as const satisfies Record<string, readonly string[]>;

export type LeadSuggestField = keyof typeof LEAD_SUGGEST_FIELDS;

export function isLeadSuggestField(field: string | null | undefined): field is LeadSuggestField {
  return !!field && Object.prototype.hasOwnProperty.call(LEAD_SUGGEST_FIELDS, field);
}

/** Most recent visible leads read per column (see SAMPLE CAP above). */
export const SUGGEST_SAMPLE_SIZE = 5000;
/** PostgREST's max rows per request. */
export const SUGGEST_PAGE_SIZE = 1000;
/** Values returned. */
export const SUGGEST_LIMIT = 50;

const keyOf = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();

/**
 * Merges case / spacing variants ("Kathmandu", "kathmandu ", "KATHMANDU") into one value shown in its most common
 * spelling, orders by frequency (then A–Z), narrows by `q` (contains, case-insensitive) and keeps the top `limit`.
 */
export function rankSuggestValues(values: Iterable<unknown>, q?: string | null, limit = SUGGEST_LIMIT): string[] {
  const groups = new Map<string, { total: number; spellings: Map<string, number> }>();
  for (const raw of values) {
    if (typeof raw !== "string") continue;
    const spelling = raw.trim().replace(/\s+/g, " ");
    if (!spelling) continue;
    const k = spelling.toLowerCase();
    let g = groups.get(k);
    if (!g) groups.set(k, (g = { total: 0, spellings: new Map() }));
    g.total++;
    g.spellings.set(spelling, (g.spellings.get(spelling) ?? 0) + 1);
  }
  const needle = q ? keyOf(q) : "";
  const ranked: Array<{ value: string; total: number }> = [];
  for (const [k, g] of groups) {
    if (needle && !k.includes(needle)) continue;
    let best = "";
    let bestN = -1;
    for (const [s, n] of g.spellings) if (n > bestN) { best = s; bestN = n; }
    ranked.push({ value: best, total: g.total });
  }
  ranked.sort((a, b) => b.total - a.total || a.value.localeCompare(b.value));
  return ranked.slice(0, Math.max(0, limit)).map((r) => r.value);
}
