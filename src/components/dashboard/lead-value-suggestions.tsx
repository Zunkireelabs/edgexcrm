"use client";

// EDGEX-229: "suggestions as you type" from values already in the tenant's leads — the Leads filter (City, Country,
// Location) and the City / School-college boxes on Add lead, Check-in, Edit profile and the GPA move step.
// Values come from GET /api/v1/leads?suggest=<field> (the leads the user can see, most-used first, no counts — see
// lib/leads/value-suggestions.ts for the 5,000-lead sample cap). Loaded once per field per page visit, and only when
// a box is first focused / a filter value box first opens. While loading (or if it fails) the box is plain free text.

import { useCallback, useState } from "react";
import { SuggestInput, type SuggestGroup, type SuggestInputProps } from "@/components/ui/suggest-input";
import type { SuggestionLoader } from "@/components/filters/toolbar/condition-body";
import { isLeadSuggestField, type LeadSuggestField } from "@/lib/leads/value-suggestions";

const cache = new Map<LeadSuggestField, Promise<string[]>>();

/** Values for one field, fetched once per page visit (a failed load is retried on the next call). */
export function loadLeadValueSuggestions(field: LeadSuggestField): Promise<string[]> {
  let p = cache.get(field);
  if (!p) {
    p = fetch(`/api/v1/leads?suggest=${encodeURIComponent(field)}`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`suggest ${field} ${r.status}`))))
      .then((j: { data?: { values?: string[] } }) => j.data?.values ?? []);
    cache.set(field, p);
    p.catch(() => cache.delete(field));
  }
  return p;
}

/** Tests only. */
export function resetLeadValueSuggestionCache() {
  cache.clear();
}

/** Leads filter text fields that suggest values (EDGEX-229). Same shape as applicationSuggestionLoader. */
const FILTER_FIELDS = new Set<string>(["city", "country", "location"]);

export const leadSuggestionLoader: SuggestionLoader = {
  supports: (fieldKey) => FILTER_FIELDS.has(fieldKey),
  load: async (fieldKey) => {
    if (!FILTER_FIELDS.has(fieldKey) || !isLeadSuggestField(fieldKey)) return [];
    return [{ items: await loadLeadValueSuggestions(fieldKey) }];
  },
};

export interface LeadValueInputProps extends Omit<SuggestInputProps, "suggestions" | "groups" | "onFocus"> {
  /** Which leads column(s) to suggest from (allowlisted server-side). */
  field: LeadSuggestField;
}

const NO_GROUPS: SuggestGroup[] = [];

/** A form text box that suggests values already in the tenant's leads; any typed value is kept. */
export function LeadValueInput({ field, keepTyped = true, ...rest }: LeadValueInputProps) {
  // Keyed by field, so a box whose column changes (the GPA step's level) never shows the previous column's values.
  const [loaded, setLoaded] = useState<{ field: LeadSuggestField; groups: SuggestGroup[] } | null>(null);
  const load = useCallback(() => {
    loadLeadValueSuggestions(field)
      .then((values) => setLoaded({ field, groups: [{ items: values }] }))
      .catch(() => {});
  }, [field]);
  const groups = loaded?.field === field ? loaded.groups : NO_GROUPS;
  return <SuggestInput {...rest} groups={groups} keepTyped={keepTyped} onFocus={load} />;
}
