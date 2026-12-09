"use client";

import { useEffect, useState } from "react";
import { orderOtherApplications, toOtherApplication, type OtherApplication } from "../lib/other-applications";

export type OtherApplicationsState =
  | { status: "loading"; rows: null }
  | { status: "error"; rows: null }
  | { status: "ready"; rows: OtherApplication[] };

// EDGEX-234: the student's other applications. GET /api/v1/applications?lead_id= is already scoped to what the signed-in
// user may see (own / branch / all), so a counselor never gets more here than on the board. Never throws: a failed
// request is the "error" state and the page carries on. A stale request is cancelled when the student or page changes.
export function useOtherApplications(leadId: string | null | undefined, currentId: string): OtherApplicationsState {
  const key = leadId ? `${leadId}|${currentId}` : null;
  const [result, setResult] = useState<{ key: string; state: OtherApplicationsState } | null>(null);

  useEffect(() => {
    if (!key || !leadId) return;
    const ctrl = new AbortController();
    (async () => {
      try {
        const res = await fetch(`/api/v1/applications?lead_id=${encodeURIComponent(leadId)}&pageSize=50`, { signal: ctrl.signal });
        if (!res.ok) throw new Error(`applications ${res.status}`);
        const body = (await res.json()) as { data?: Record<string, unknown>[] };
        if (ctrl.signal.aborted) return;
        const rows = orderOtherApplications((Array.isArray(body.data) ? body.data : []).map(toOtherApplication).filter((a) => a.id !== currentId));
        setResult({ key, state: { status: "ready", rows } });
      } catch (e) {
        if (ctrl.signal.aborted || (e instanceof DOMException && e.name === "AbortError")) return;
        setResult({ key, state: { status: "error", rows: null } });
      }
    })();
    return () => ctrl.abort();
  }, [key, leadId, currentId]);

  if (!key || !result || result.key !== key) return { status: "loading", rows: null };
  return result.state;
}
