"use client";

import { useEffect, useState } from "react";
import type { BrandedBrand } from "@/lib/email/template/branded-message";
import type { TemplateFacts } from "../lib/render";

export interface TemplateValuesData {
  values: Record<string, string>;
  facts: TemplateFacts;
  /** The logged-in staff member who sends (name null = no display name). */
  sender: { name: string | null };
  /** The look of a designed email / light reply for any sender, resolved by the server (defaults when nothing is set). */
  brand?: BrandedBrand;
  mailing_address?: string | null;
}

/**
 * The lead's {{placeholder}} values + the brand from the server (the same ones the send uses). null while loading or if it failed.
 * Without a lead (a reply on a contact's thread) only the brand, company and sender come back.
 */
export function useTemplateValues(leadId: string | undefined, enabled: boolean) {
  const [data, setData] = useState<TemplateValuesData | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    fetch(`/api/v1/email/template-values${leadId ? `?lead_id=${encodeURIComponent(leadId)}` : ""}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (!cancelled && j?.data) setData(j.data as TemplateValuesData); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [leadId, enabled]);
  return enabled ? data : null;
}
