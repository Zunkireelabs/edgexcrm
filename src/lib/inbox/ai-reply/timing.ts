// Small pure helpers for the chat latency log lines.

/** end - start in ms, or null when either is missing or the result is negative nonsense (clock skew beyond a minute). */
export function lagMs(start: number | null | undefined, end: number | null | undefined): number | null {
  if (typeof start !== "number" || typeof end !== "number" || !Number.isFinite(start) || !Number.isFinite(end)) return null;
  const d = end - start;
  return d < -60_000 ? null : Math.max(0, d);
}


/** Chatwoot's created_at: epoch seconds (number or numeric string) or an ISO date. ms epoch, or null when missing or unparseable. */
export function parseProviderTimestamp(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const n = typeof raw === "number" ? raw : /^\d+(\.\d+)?$/.test(String(raw).trim()) ? Number(raw) : NaN;
  if (Number.isFinite(n)) return n < 1e12 ? Math.round(n * 1000) : Math.round(n);
  const t = Date.parse(String(raw));
  return Number.isFinite(t) ? t : null;
}

