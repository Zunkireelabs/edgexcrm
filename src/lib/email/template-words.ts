// The words of a ready-made design and the limits on them, shared by the one-to-one send and email campaigns.
// Words only: brand, logo, colours and sender are never read from the browser.
import { isDesignId, type DesignId } from "@/industries/education-consultancy/features/email-templates/lib/templates";
import type { TemplateBrand } from "@/industries/education-consultancy/features/email-templates/lib/render";
import type { BrandedBrand } from "./template/branded-message";

export interface TemplateWords {
  design: DesignId;
  eyebrow: string;
  heading: string;
  body_html: string;
  cta_label: string;
  cta_url: string;
  signoff: string;
}

const MAX = { eyebrow: 120, heading: 300, cta_label: 80, signoff: 120, body_html: 200_000 };
const str = (v: unknown) => (typeof v === "string" ? v : null);

export const LINK_MESSAGE = "The button link must start with https:// or mailto:";
export const isSafeLink = (url: string) => /^https:\/\/[^\s"'<>]+$/i.test(url) || /^mailto:[^\s"'<>]+$/i.test(url);

/** Known design and plain-text limits. The link is checked separately (isSafeLink): a half-typed one may still be saved. */
export function readTemplateWords(t: Record<string, unknown>): { ok: true; words: TemplateWords } | { ok: false; field: string; message: string } {
  if (!isDesignId(t.design)) return { ok: false, field: "design", message: "Unknown design" };
  const eyebrow = str(t.eyebrow) ?? "", heading = str(t.heading) ?? "", ctaLabel = str(t.cta_label) ?? "", signoff = str(t.signoff) ?? "";
  const bodyHtml = str(t.body_html);
  if (bodyHtml === null || bodyHtml.length > MAX.body_html) return { ok: false, field: "body_html", message: "The message is missing or too long" };
  if (eyebrow.length > MAX.eyebrow || heading.length > MAX.heading || ctaLabel.length > MAX.cta_label || signoff.length > MAX.signoff) {
    return { ok: false, field: "", message: "A text field is too long" };
  }
  return { ok: true, words: { design: t.design, eyebrow, heading, body_html: bodyHtml, cta_label: ctaLabel, cta_url: (str(t.cta_url) ?? "").trim(), signoff } };
}

/** A campaign's saved design from a request body: the word limits, plus a bound on the link. Anything else in it is dropped. */
export function readDesign(value: unknown): ReturnType<typeof readTemplateWords> {
  const read = readTemplateWords(value && typeof value === "object" ? (value as Record<string, unknown>) : {});
  if (read.ok && read.words.cta_url.length > 2000) return { ok: false, field: "cta_url", message: "The button link is too long" };
  return read;
}

/** The server's brand in the shape the renderer takes. */
export function toTemplateBrand(brand: BrandedBrand, mailingAddress: string | null): TemplateBrand {
  return {
    name: brand.name, logoUrl: brand.logoUrl, color: brand.color, accent: brand.accent, helpEmail: brand.helpEmail, mailingAddress,
    assetBase: (process.env.NEXT_PUBLIC_APP_URL ?? "").trim().replace(/\/+$/, "") || null,
    links: brand.links ?? null, iconBase: brand.iconBase ?? null,
  };
}
