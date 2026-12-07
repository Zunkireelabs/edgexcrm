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
  /** Owner only: the active team members the signature can be signed as (EDGEX-214). Absent for everyone else. */
  sign_as_options?: { user_id: string; name: string }[];
}

/**
 * The lead's {{placeholder}} values + the brand from the server (the same ones the send uses). null while loading or if it failed.
 * Without a lead (a reply on a contact's thread) only the brand, company and sender come back.
 */
export function useTemplateValues(leadId: string | undefined, enabled: boolean, signAs = "") {
  const [data, setData] = useState<TemplateValuesData | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const qs = new URLSearchParams();
    if (leadId) qs.set("lead_id", leadId);
    if (signAs) qs.set("sign_as", signAs);
    fetch(`/api/v1/email/template-values${qs.size ? `?${qs}` : ""}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => { if (!cancelled && j?.data) setData(j.data as TemplateValuesData); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [leadId, enabled, signAs]);
  return enabled ? data : null;
}
