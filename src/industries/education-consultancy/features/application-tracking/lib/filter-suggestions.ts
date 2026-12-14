// EDGEX-228: "suggestions as you type" for the Applications filter's University and Program text fields.
// Read-only GETs on existing endpoints (no new route):
//   University: partner colleges (Settings, the list Add application suggests) + names already on applications
//   Program:    study programs (Settings, the catalog Add application suggests) + names already on applications
// The names already on applications matter because the filter matches the stored text: a legacy free-typed
// university that isn't a partner college can still be found. Loaded once per page, only when one of the
// two value boxes first opens. No counts: the page's facet data has none for these two fields.

import type { SuggestGroup } from "@/components/ui/suggest-input";
import type { SuggestionLoader } from "@/components/filters/toolbar/condition-body";

const LABELS = {
  university: { catalog: "Partner universities", used: "Other universities on applications" },
  program: { catalog: "Programs", used: "Other programs on applications" },
} as const;
type SuggestKey = keyof typeof LABELS;

const isSuggestKey = (k: string): k is SuggestKey => k === "university" || k === "program";

/** Catalog names first, then names on applications that aren't in the catalog (case-insensitive), each sorted. */
export function suggestionGroups(catalog: string[], used: string[], labels: { catalog: string; used: string }): SuggestGroup[] {
  const sortUnique = (names: string[]) => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const n of names) {
      const t = n?.trim();
      if (!t || seen.has(t.toLowerCase())) continue;
      seen.add(t.toLowerCase());
      out.push(t);
    }
    return out.sort((a, b) => a.localeCompare(b));
  };
  const first = sortUnique(catalog);
  const inFirst = new Set(first.map((n) => n.toLowerCase()));
  const rest = sortUnique(used).filter((n) => !inFirst.has(n.toLowerCase()));
  return [
    { label: labels.catalog, items: first },
    { label: labels.used, items: rest },
  ].filter((g) => g.items.length > 0);
}

async function getData<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} ${res.status}`);
  return ((await res.json()) as { data: T }).data;
}

let usedNames: Promise<{ universities: string[]; programs: string[] }> | null = null;
const cache = new Map<SuggestKey, Promise<SuggestGroup[]>>();

async function loadGroups(key: SuggestKey): Promise<SuggestGroup[]> {
  usedNames ??= getData<{ universities: string[]; programs: string[] }>("/api/v1/applications/suggestions");
  const catalogReq =
    key === "university"
      ? getData<{ name: string }[]>("/api/v1/partner-colleges").then((rows) => (rows ?? []).map((r) => r.name))
      : getData<string[]>("/api/v1/study-programs?distinct_names=true");
  const [catalog, used] = await Promise.allSettled([catalogReq, usedNames]);
  if (catalog.status === "rejected" && used.status === "rejected") throw catalog.reason;
  if (used.status === "rejected") usedNames = null;
  // A partial list is shown now but not kept: the next open tries again for the full one.
  if (catalog.status === "rejected" || used.status === "rejected") queueMicrotask(() => cache.delete(key));
  const usedList = used.status === "fulfilled" ? (key === "university" ? used.value.universities : used.value.programs) : [];
  return suggestionGroups(catalog.status === "fulfilled" ? catalog.value ?? [] : [], usedList ?? [], LABELS[key]);
}

export const applicationSuggestionLoader: SuggestionLoader = {
  supports: isSuggestKey,
  load(fieldKey) {
    if (!isSuggestKey(fieldKey)) return Promise.resolve([]);
    let p = cache.get(fieldKey);
    if (!p) {
      p = loadGroups(fieldKey);
      cache.set(fieldKey, p);
      p.catch(() => cache.delete(fieldKey)); // a failed load is retried on the next open
    }
    return p;
  },
};

/** Tests only: forget the loaded lists. */
export function resetApplicationSuggestionCache() {
  cache.clear();
  usedNames = null;
}
