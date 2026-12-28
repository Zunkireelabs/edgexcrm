import { isSameCity } from "@/lib/leads/submission-normalize";
import type { FormConfig } from "@/types/database";

/**
 * Display-ready "what the lead filled in" rows for the new-lead email (EDGEX-190).
 *
 * Pure and defensive: it never throws, because a broken answers list must never stop the email. HTML escaping is NOT
 * done here — `renderEmailLayout` escapes every row value, so escaping twice would show `&amp;` in the inbox.
 */
export interface LeadAnswerRow {
  label: string;
  value: string;
}

const MAX_ROWS = 15;
const MAX_VALUE_LENGTH = 200;

/** Field types that never belong in the answers list (files are not text; email/tel are already their own rows). */
const SKIPPED_TYPES = new Set(["file", "email", "tel"]);
/** Names the email already shows elsewhere (Email / Phone rows, the heading). */
const SHOWN_ELSEWHERE = new Set(["first_name", "last_name", "email", "phone"]);
/** Lead columns listed for a lead that has no form (manual / API leads), in this order. */
const FALLBACK_COLUMNS: [string, string][] = [
  ["destinations", "Destinations"],
  ["field_of_study", "Field of study"],
  ["degree_level", "Degree level"],
  ["city", "City"],
  ["country", "Country"],
];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Attribution names are covered by the Source row. */
function isAttribution(name: string): boolean {
  return name.startsWith("intake_") || name.startsWith("utm_");
}

/** Flags / emoji out (EDGEX-241); line breaks stay, only runs of spaces and tabs collapse. */
function stripFlags(s: string): string {
  return s.replace(/[\p{Regional_Indicator}\p{Extended_Pictographic}\u200D\uFE0E\uFE0F]/gu, "").replace(/[ \t]+/g, " ").trim();
}

/** `preferred_intake` / `preferredIntake` -> "Preferred intake". */
export function humanizeKey(key: string): string {
  const spaced = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : key;
}

function isEmpty(v: unknown): boolean {
  if (v === null || v === undefined || v === false) return true;
  if (typeof v === "string") return v.trim() === "";
  if (Array.isArray(v)) return v.length === 0;
  return false;
}

/** One primitive as text; null for anything not displayable (objects, ids, empty). */
function formatPrimitive(v: unknown, options?: { label: string; value: string }[]): string | null {
  if (v === null || v === undefined || v === false) return null;
  if (v === true) return "Yes";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : null;
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (!s) return null;
  const opt = options?.find((o) => o.value === s);
  if (opt?.label?.trim()) return stripFlags(opt.label) || null;
  if (UUID_RE.test(s)) return null; // an internal id (e.g. entity_select) means nothing to the reader
  return stripFlags(s) || null; // no flags anywhere (EDGEX-241); a flag-only value is empty
}

function formatValue(v: unknown, options?: { label: string; value: string }[]): string | null {
  if (Array.isArray(v)) {
    const parts = v.map((x) => formatPrimitive(x, options)).filter((x): x is string => !!x);
    return parts.length ? parts.join(", ") : null;
  }
  return formatPrimitive(v, options);
}

function clip(s: string): string {
  return s.length > MAX_VALUE_LENGTH ? `${s.slice(0, MAX_VALUE_LENGTH)}…` : s;
}

function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

/** `limit: null` (the lead page) returns every row with its full value; the default (the email) caps and clips. */
export function buildLeadAnswerRows(
  formConfig: FormConfig | null,
  lead: Record<string, unknown>,
  { limit = MAX_ROWS }: { limit?: number | null } = {},
): LeadAnswerRow[] {
  const rows: LeadAnswerRow[] = [];
  try {
    const custom = asRecord(lead?.custom_fields);
    const shown = new Set<string>();
    const byName = new Map<string, LeadAnswerRow>();

    const push = (name: string, label: string, raw: unknown, options?: { label: string; value: string }[]) => {
      shown.add(name);
      if (SHOWN_ELSEWHERE.has(name) || isAttribution(name) || isEmpty(raw)) return;
      const value = formatValue(raw, options);
      if (!value) return;
      const row = { label: label.trim() || humanizeKey(name), value: limit === null ? value : clip(value) };
      rows.push(row);
      byName.set(name, row);
    };

    const steps = Array.isArray(formConfig?.steps) ? formConfig!.steps : null;
    if (steps) {
      for (const step of steps) {
        for (const field of Array.isArray(step?.fields) ? step.fields : []) {
          if (!field?.name || SKIPPED_TYPES.has(field.type)) continue;
          // A real lead column wins; otherwise the answer lives in custom_fields.
          const fromColumn = lead?.[field.name];
          const raw = !isEmpty(fromColumn) ? fromColumn : custom[field.name];
          const options = field.type === "select" || field.type === "radio" ? field.options : undefined;
          push(field.name, (field.label ?? "").trim() || humanizeKey(field.name), raw, options);
        }
      }
    } else {
      // Manual / API lead: no form to walk, so list the profile columns that carry information.
      for (const [name, label] of FALLBACK_COLUMNS) push(name, label, lead?.[name]);
    }

    // Keys the form config does not list (external forms send their own) — after the form's own fields.
    for (const [key, raw] of Object.entries(custom)) {
      if (shown.has(key)) continue;
      push(key, humanizeKey(key), raw);
    }

    // Before the cap, so a repeated city never takes a slot.
    const cityName = byName.get("city_name");
    if (cityName && isSameCity(cityName.value, byName.get("city")?.value)) rows.splice(rows.indexOf(cityName), 1);
  } catch {
    // Never stop the email: return whatever was built before the bad shape.
  }

  if (limit !== null && rows.length > limit) {
    const kept = rows.slice(0, limit - 1);
    const extra = rows.length - kept.length;
    return [...kept, { label: "More", value: `${extra} more answer${extra === 1 ? "" : "s"} in EdgeX` }];
  }
  return rows;
}
