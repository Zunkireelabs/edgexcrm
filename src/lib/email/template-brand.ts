import { createServiceClient } from "@/lib/supabase/server";
import type { BrandedBrand } from "./template/branded-message";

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
}
export interface TemplateBrandTenant { logo_url: string | null; primary_color: string | null }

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
      supabase.from("tenants").select("logo_url, primary_color").eq("id", tenantId).maybeSingle(),
    ]);
    return buildTemplateBrand(name, settingsRes.data as unknown as TemplateBrandSettings | null, tenantRes.data as unknown as TemplateBrandTenant | null);
  } catch {
    return buildTemplateBrand(name, null, null);
  }
}
