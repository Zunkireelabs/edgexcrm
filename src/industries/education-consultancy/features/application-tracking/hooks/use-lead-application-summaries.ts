"use client";

import { useEffect, useMemo, useState } from "react";
import type { LeadApplicationSummary } from "../lib/lead-application-summaries";

export interface LeadApplicationSummariesState {
  /** null until the first answer for the current rows arrives (or when disabled / failed). */
  data: Map<string, LeadApplicationSummary[]> | null;
  /** The last request failed: the cell shows "—", never "None". */
  error: boolean;
}

// EDGEX-216: applications for the Leads rows on screen. Fetches when the SET of visible ids changes (order
// doesn't matter), cancels a stale request, and does nothing at all when disabled (non-education tenants,
// or the Applications column is hidden). Only the rendered page is ever asked about, never the whole tenant.
export function useLeadApplicationSummaries(leadIds: string[], enabled: boolean): LeadApplicationSummariesState {
  const key = useMemo(() => Array.from(new Set(leadIds)).sort().join(","), [leadIds]);
  const [result, setResult] = useState<{ key: string; data: Map<string, LeadApplicationSummary[]> | null; error: boolean } | null>(null);

  useEffect(() => {
    if (!enabled || !key) return;
    const ctrl = new AbortController();
    (async () => {
      try {
        const res = await fetch(`/api/v1/applications/by-leads?lead_ids=${encodeURIComponent(key)}`, { signal: ctrl.signal });
        if (!res.ok) throw new Error(`by-leads ${res.status}`);
        const body = (await res.json()) as { data?: Record<string, LeadApplicationSummary[]> };
        if (ctrl.signal.aborted) return;
        setResult({ key, data: new Map(Object.entries(body.data ?? {})), error: false });
      } catch (e) {
        if (ctrl.signal.aborted || (e instanceof DOMException && e.name === "AbortError")) return;
        setResult({ key, data: null, error: true });
      }
    })();
    return () => ctrl.abort();
  }, [key, enabled]);

  // An answer only counts for the rows it was asked about; until the new one lands the cell shows loading.
  if (!enabled || !result || result.key !== key) return { data: null, error: false };
  return { data: result.data, error: result.error };
}
