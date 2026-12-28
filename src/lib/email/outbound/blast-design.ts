// A campaign that uses one of the ready-made designs: whether its words are complete, and the email one person gets.
import {
  fillInsByPart, fillPlaceholders, PART_LABELS, renderTemplateEmail, toPlain, type TemplateBrand,
} from "@/industries/education-consultancy/features/email-templates/lib/render";
import { readyEmail } from "@/industries/education-consultancy/features/email-templates/lib/templates";
import { resolveTenantTemplateBrand } from "@/lib/email/template-brand";
import { isSafeLink, LINK_MESSAGE, toTemplateBrand, type TemplateWords } from "@/lib/email/template-words";

export interface DesignedCampaign {
  words: TemplateWords;
  brand: TemplateBrand;
}

/** The brand always comes from the server. Load once per campaign, not once per recipient. */
export async function loadDesignedCampaign(
  tenantId: string,
  words: TemplateWords,
  options?: { throwOnReadError?: boolean },
): Promise<DesignedCampaign> {
  const { brand, mailingAddress } = await resolveTenantTemplateBrand(tenantId, options);
  return { words, brand: toTemplateBrand(brand, mailingAddress) };
}

// A campaign knows only these two about every recipient.
const KNOWN = { first_name: "there", company: "your company" };

const plainWords = (html: string) => toPlain(html).replace(/\s+/g, " ").trim();

/** Why this design cannot be previewed or sent yet, or null when it is complete. */
export function designProblem(subject: string, words: TemplateWords): string | null {
  const parts = { subject, eyebrow: words.eyebrow, heading: words.heading, body: words.body_html, cta: words.cta_label, signoff: words.signoff };
  const problems = fillInsByPart(parts).map((f) => `Fill in: ${f.name} (in ${f.where.join(", ")}).`);
  // Any {{…}} still there once the two known ones are filled, including dotted ones like {{lead.city}}.
  const unknown = new Map<string, string[]>();
  for (const key of Object.keys(PART_LABELS) as (keyof typeof PART_LABELS)[]) {
    for (const [token] of fillPlaceholders(parts[key], KNOWN).matchAll(/\{\{[^{}]*\}\}/g)) {
      const where = unknown.get(token) ?? [];
      if (!where.includes(PART_LABELS[key])) unknown.set(token, [...where, PART_LABELS[key]]);
    }
  }
  for (const [token, where] of unknown) {
    problems.push(`${token} is still in: ${where.join(", ")}. A campaign can only fill {{first_name}} and {{company}}.`);
  }
  if (words.cta_url && !isSafeLink(words.cta_url)) problems.push(LINK_MESSAGE);
  // An empty body, or still the starter sentence, is not a message.
  const body = plainWords(words.body_html);
  if (!body || body === plainWords(readyEmail("blank").bodyHtml)) problems.push("Write your message first.");
  return problems.length ? problems.join(" ") : null;
}

export function composeDesignedEmail(subjectTemplate: string, designed: DesignedCampaign, lead: Record<string, unknown>) {
  const { words, brand } = designed;
  const first = typeof lead.first_name === "string" ? lead.first_name.trim() : "";
  const values = { first_name: first || "there", company: brand.name };
  const { html } = renderTemplateEmail({
    design: words.design,
    content: {
      eyebrow: words.eyebrow, heading: words.heading, bodyHtml: words.body_html, ctaLabel: words.cta_label, ctaUrl: words.cta_url,
      signoff: words.signoff, preheader: "A message from {{company}}",
    },
    brand, facts: {}, step: null, showFacts: false, icon: null, banner: false, sender: { name: null }, values,
    unsubscribeSlot: true,
  });
  return { subject: fillPlaceholders(subjectTemplate, values), bodyHtml: html };
}
