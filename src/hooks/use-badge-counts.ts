"use client";

import { useState, useEffect, useCallback } from "react";

interface BadgeCounts {
  unread_notifications: number;
  unread_leads: number;
  unread_lead_ids: string[];
  outreach_due: number;
}

const DEFAULT_COUNTS: BadgeCounts = {
  unread_notifications: 0,
  unread_leads: 0,
  unread_lead_ids: [],
  outreach_due: 0,
};

// EDGEX-256: the shell and the Leads table both use this hook, so mounts and polls that land together share ONE request.
let inflight: Promise<BadgeCounts | null> | null = null;

function fetchCounts(): Promise<BadgeCounts | null> {
  if (!inflight) inflight = requestCounts().finally(() => { inflight = null; });
  return inflight;
}

async function requestCounts(): Promise<BadgeCounts | null> {
  try {
    const res = await fetch("/api/v1/badge-counts");
    if (!res.ok) return null;
    const json = await res.json();
    return json.data ?? null;
  } catch {
    // Non-fatal — silently ignore network errors
    return null;
  }
}

export function useBadgeCounts() {
  const [counts, setCounts] = useState<BadgeCounts>(DEFAULT_COUNTS);

  // Exposed for callers that want to force a refresh (e.g. after opening a lead).
  const refresh = useCallback(async () => {
    const data = await fetchCounts();
    if (data) setCounts(data);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let loading = false;
    const load = async () => {
      if (loading) return;
      loading = true;
      const data = await fetchCounts();
      loading = false;
      if (!cancelled && data) setCounts(data);
    };
    load();
    const interval = setInterval(load, 30000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  return { counts, refresh };
}
