// A saved design and the company's look, in the shapes the ready-made email renderer takes. Used by the composer and the list.
import type { TemplateValuesData } from "@/industries/education-consultancy/features/email-templates/hooks/use-template-values";
import type { TemplateBrand } from "@/industries/education-consultancy/features/email-templates/lib/render";
import { initialTemplateState, type TemplateState } from "@/industries/education-consultancy/features/email-templates/lib/state";
import type { DesignId } from "@/industries/education-consultancy/features/email-templates/lib/templates";
import type { EmailBlastRow } from "./types";

/** The editor's state for a saved design, or the starter words (with a button label, so a Button link can be added). */
export function wordsFrom(design: EmailBlastRow["design"]): TemplateState {
  const start = initialTemplateState();
  if (!design) return { ...start, ctaLabel: "Book a session" };
  return {
    ...start, design: design.design as DesignId, eyebrow: design.eyebrow, heading: design.heading, bodyHtml: design.body_html,
    ctaLabel: design.cta_label, ctaUrl: design.cta_url, signoff: design.signoff,
  };
}

export function brandOf(data: TemplateValuesData | null): TemplateBrand | null {
  const b = data?.brand;
  if (!b) return null;
  return {
    name: b.name, logoUrl: b.logoUrl, color: b.color, accent: b.accent, helpEmail: b.helpEmail, mailingAddress: data?.mailing_address ?? null,
    links: b.links ?? null, iconBase: b.iconBase ?? null, assetBase: typeof window !== "undefined" ? window.location.origin : null,
  };
}
