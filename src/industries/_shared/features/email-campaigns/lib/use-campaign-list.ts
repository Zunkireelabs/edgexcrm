"use client";

// Filter, search, paging and the numbers of a campaign list page (Email campaigns and SMS, EDGEX-321).
import { useCallback, useEffect, useRef, useState } from "react";

export const PAGE_SIZE = 20;
const SEARCH_WAIT_MS = 300;

export type CampaignFilter = "all" | "draft" | "scheduled" | "sent" | "attention";

export interface CampaignSummary {
  counts: Record<CampaignFilter, number>;
  last30: { sent: number; failed: number; campaigns: number };
  weeks: number[];
  next?: { id: string; name: string; scheduled_for: string } | null;
  problem?: { id: string; name: string; failure_reason: string | null } | null;
}

export type CampaignGet = <D>(url: string) => Promise<{ data: D; meta?: { total: number } }>;

interface Loaded<T> {
  items: T[];
  total: number;
  /** Whether a filter or search produced this result: decides between "Nothing found" and the first-time page. */
  filtered: boolean;
  /** "Show more" has asked for the last page: there is nothing further to fetch. */
  atEnd: boolean;
}

export function useCampaignList<T extends { id: string }>(base: string, get: CampaignGet) {
  const [filter, setFilter] = useState<CampaignFilter>("all");
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [loaded, setLoaded] = useState<Loaded<T> | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  /** Which filter and search the last answer was for: until it matches the current one, the list is loading. */
  const [answered, setAnswered] = useState<{ key: string; error: string | null } | null>(null);
  const key = `${filter} ${search}`;
  const loading = answered?.key !== key;
  const error = loading ? null : answered.error;
  /** undefined = still loading, null = could not be read (the page then shows no numbers). */
  const [summary, setSummary] = useState<CampaignSummary | null | undefined>(undefined);
  // Every list request takes a number; an answer that is no longer the latest is dropped.
  const latest = useRef(0);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), SEARCH_WAIT_MS);
    return () => clearTimeout(timer);
  }, [query]);

  const load = useCallback(
    /** `onScreen` (Show more only): the ids already listed. */
    async (page: number, onScreen?: Set<string>) => {
      const mine = ++latest.current;
      const params = new URLSearchParams({ pageSize: String(PAGE_SIZE) });
      if (filter !== "all") params.set("status", filter);
      if (search) params.set("q", search);
      try {
        const fetchPage = () => {
          params.set("page", String(page));
          return get<T[]>(`${base}?${params}`);
        };
        let { data, meta } = await fetchPage();
        // Campaigns created meanwhile push rows down, so a page can be all repeats: go on until one brings something new.
        while (onScreen && mine === latest.current && data.every((b) => onScreen.has(b.id)) && page * PAGE_SIZE < (meta?.total ?? 0)) {
          page += 1;
          ({ data, meta } = await fetchPage());
        }
        if (mine !== latest.current) return;
        const total = meta?.total ?? data.length;
        setLoaded((prev) => {
          const kept = onScreen ? (prev?.items ?? []) : [];
          const seen = new Set(kept.map((b) => b.id));
          return {
            items: [...kept, ...data.filter((b) => !seen.has(b.id))],
            total,
            filtered: filter !== "all" || !!search,
            atEnd: !!onScreen && page * PAGE_SIZE >= total,
          };
        });
        setAnswered({ key: `${filter} ${search}`, error: null });
      } catch (e) {
        if (mine !== latest.current) return;
        if (!onScreen) setLoaded(null);
        setAnswered({ key: `${filter} ${search}`, error: (e as Error).message });
      }
      setLoadingMore(false);
    },
    [base, get, filter, search],
  );

  const loadSummary = useCallback(() => {
    get<CampaignSummary>(`${base}/summary`)
      .then(({ data }) => setSummary(data?.counts ? data : null))
      .catch(() => setSummary(null));
  }, [base, get]);

  useEffect(() => void Promise.resolve().then(() => load(1)), [load]);
  useEffect(loadSummary, [loadSummary]);

  return {
    filter,
    setFilter,
    query,
    setQuery,
    items: loaded?.items ?? [],
    total: loaded?.total ?? 0,
    filtered: loaded?.filtered ?? false,
    hasMore: !!loaded && !loaded.atEnd && loaded.items.length < loaded.total,
    loaded: !!loaded,
    loading,
    loadingMore,
    error,
    summary,
    // Counted from what is on screen, so a deleted row does not make the next page skip one.
    showMore: () => {
      setLoadingMore(true);
      setAnswered((prev) => prev && { ...prev, error: null });
      const items = loaded?.items ?? [];
      load(Math.floor(items.length / PAGE_SIZE) + 1, new Set(items.map((b) => b.id)));
    },
    clear: () => {
      setFilter("all");
      setQuery("");
      setSearch("");
    },
    remove: (id: string) => {
      const left = (loaded?.items.length ?? 0) - 1;
      setLoaded((prev) => prev && { ...prev, items: prev.items.filter((b) => b.id !== id), total: prev.total - 1 });
      if (left <= 0) load(1);
      loadSummary();
    },
    patch: (id: string, change: Partial<T>) => {
      setLoaded((prev) => prev && { ...prev, items: prev.items.map((b) => (b.id === id ? { ...b, ...change } : b)) });
      loadSummary();
    },
  };
}
