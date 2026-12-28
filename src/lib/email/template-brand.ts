import { createServiceClient } from "@/lib/supabase/server";
import type { BrandedBrand } from "./template/branded-message";
import { cleanFooterLinks } from "./template/footer-links";

// ONE place that turns the tenant's email settings into the look of a designed email (name, logo, colours, help address, footer
// address). Used by the no-reply sender and by the company sender, so both look the same. Brand values always come from here
// (the server), never from the client. Nothing configured = the renderer's own defaults (name as text, default colours).

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface TemplateBrandSettings {
  reply_to: string | null;
  template_color: string | null;
  template_accent: string | null;
  template_logo_url: string | null;
  mailing_address?: string | null;
  /** Migration 302. Absent / null on old rows and on a database that has not run it yet: no links. */
  footer_links?: unknown;
}
export interface TemplateBrandTenant { logo_url: string | null; primary_color: string | null; /** tenants.industry_id (already on the row; no new read). */ industry_id?: string | null }

/** ONE place that decides who gets the new footer wording (EDGEX-237): education_consultancy only; anything else = classic. */
export function footerStyleFor(industryId: string | null | undefined): "education" | "classic" {
  return industryId === "education_consultancy" ? "education" : "classic";
}

/** Where the footer's social icons are hosted: our own app, https only. null (e.g. a localhost build) = text links instead of icons. */
export function iconBaseUrl(appUrl: string | undefined = process.env.NEXT_PUBLIC_APP_URL || "https://edgex.zunkireelabs.com"): string | null {
  return /^https:\/\/[^\s/]+/i.test(appUrl ?? "") ? `${appUrl!.replace(/\/+$/, "")}/email/social` : null;
}

/**
 * The footer links, read on their own so a database that has not run migration 302 yet can never break the main settings read
 * (which carries the logo and colors). Any error = no links.
 */
export async function loadFooterLinks(tenantId: string): Promise<unknown> {
  try {
    const supabase = await createServiceClient();
    const { data, error } = await supabase.from("tenant_email_settings").select("footer_links").eq("tenant_id", tenantId).maybeSingle();
    return error ? null : (data as { footer_links?: unknown } | null)?.footer_links ?? null;
  } catch {
    return null;
  }
}

/** Pure: the brand + footer address from the settings row and the tenant row. */
export function buildTemplateBrand(
  name: string,
  s: Partial<TemplateBrandSettings> | null,
  t: Partial<TemplateBrandTenant> | null,
): { brand: BrandedBrand; mailingAddress: string | null } {
  const replyTo = typeof s?.reply_to === "string" && EMAIL.test(s.reply_to) ? s.reply_to : null;
  return {
    brand: {
      name,
      // The layout's own logo link wins; the company logo is the fallback (the layout then falls back to the name).
      logoUrl: s?.template_logo_url || t?.logo_url || null,
      color: s?.template_color ?? t?.primary_color ?? null,
      accent: s?.template_accent ?? null,
      helpEmail: replyTo,
      links: cleanFooterLinks(s?.footer_links),
      iconBase: iconBaseUrl(),
      footerStyle: footerStyleFor(t?.industry_id),
    },
    mailingAddress: typeof s?.mailing_address === "string" && s.mailing_address.trim() ? s.mailing_address.trim() : null,
  };
}

/** The brand for the company sender (which needs no no-reply address). Never throws: any error gives the defaults. */
export async function resolveCompanyTemplateBrand(tenantId: string, name: string): Promise<{ brand: BrandedBrand; mailingAddress: string | null }> {
  try {
    const supabase = await createServiceClient();
    const [settingsRes, tenantRes] = await Promise.all([
      supabase.from("tenant_email_settings").select("reply_to, template_color, template_accent, template_logo_url, mailing_address").eq("tenant_id", tenantId).maybeSingle(),
      supabase.from("tenants").select("logo_url, primary_color, industry_id").eq("id", tenantId).maybeSingle(),
    ]);
    const settings = settingsRes.data ? { ...(settingsRes.data as unknown as TemplateBrandSettings), footer_links: await loadFooterLinks(tenantId) } : null;
    return buildTemplateBrand(name, settings, tenantRes.data as unknown as TemplateBrandTenant | null);
  } catch {
    return buildTemplateBrand(name, null, null);
  }
}

const cleanName = (name: string) => name.replace(/[\r\n<>]/g, "").trim().slice(0, 120);

/**
 * The look + company name for a designed email from ANY sender, including a staff member's own Gmail, even when the tenant has no
 * verified company sender or no-reply address (name as text, default colours). Same values as the company / no-reply senders: the
 * company name is the sender name set in Settings, else the tenant name. Never throws, except with `throwOnReadError`: a bulk
 * send must stop rather than go out under the default name. A company with no settings row is not an error either way.
 */
export async function resolveTenantTemplateBrand(
  tenantId: string,
  { throwOnReadError = false } = {},
): Promise<{ brand: BrandedBrand; mailingAddress: string | null }> {
  try {
    const supabase = await createServiceClient();
    const [settingsRes, tenantRes] = await Promise.all([
      supabase.from("tenant_email_settings").select("from_name, reply_to, template_color, template_accent, template_logo_url, mailing_address").eq("tenant_id", tenantId).maybeSingle(),
      supabase.from("tenants").select("name, logo_url, primary_color, industry_id").eq("id", tenantId).maybeSingle(),
    ]);
    const failed = settingsRes.error ?? tenantRes.error;
    if (failed && throwOnReadError) throw new Error(`could not read the brand settings: ${failed.message}`);
    const s = settingsRes.data as unknown as (TemplateBrandSettings & { from_name: string | null }) | null;
    const t = tenantRes.data as unknown as (TemplateBrandTenant & { name: string | null }) | null;
    const name = cleanName(s?.from_name || t?.name || "EdgeX") || "EdgeX";
    return buildTemplateBrand(name, s ? { ...s, footer_links: await loadFooterLinks(tenantId) } : s, t);
  } catch (err) {
    if (throwOnReadError) throw err;
    return buildTemplateBrand("EdgeX", null, null);
  }
}
