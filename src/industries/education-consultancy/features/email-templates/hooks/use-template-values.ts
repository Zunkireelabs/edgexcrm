"use client";

import { useEffect, useState } from "react";
import type { TemplateFacts } from "../lib/render";

export interface TemplateValuesData {
  values: Record<string, string>;
  facts: TemplateFacts;
  /** The logged-in staff member who sends (name null = no display name). */
  sender: { name: string | null };
}

/** The lead's {{placeholder}} values from the server (the same ones the send uses). null while loading or if it failed. */
export function useTemplateValues(leadId: string | undefined, enabled: boolean) {
  const [data, setData] = useState<TemplateValuesData | null>(null);
  useEffect(() => {
    if (!enabled || !leadId) return;
    let cancelled = false;
    fetch(`/api/v1/email/template-values?lead_id=${encodeURIComponent(leadId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (!cancelled && j?.data) setData(j.data as TemplateValuesData); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [leadId, enabled]);
  return enabled && leadId ? data : null;
}
