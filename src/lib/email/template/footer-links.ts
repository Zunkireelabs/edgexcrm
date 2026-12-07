// Footer links of designed emails (EDGEX-212): the shape, the one cleaning function and the labels. Pure: used by the API route
// (validation), the brand builder (server) and the renderer (server + browser).

export const FOOTER_LINK_KEYS = ["website", "facebook", "instagram", "linkedin", "youtube", "tiktok", "x", "privacy", "terms"] as const;
export type FooterLinkKey = (typeof FOOTER_LINK_KEYS)[number];
export type FooterLinks = Partial<Record<FooterLinkKey, string>>;

/** The social networks that get an icon, in display order. */
export const SOCIAL_KEYS = ["facebook", "instagram", "linkedin", "youtube", "tiktok", "x"] as const;
export const SOCIAL_LABELS: Record<(typeof SOCIAL_KEYS)[number], string> = {
  facebook: "Facebook", instagram: "Instagram", linkedin: "LinkedIn", youtube: "YouTube", tiktok: "TikTok", x: "X",
};

export const MAX_LINK_LENGTH = 500;

/** One value: a trimmed https URL of at most 500 characters, or null. */
export function cleanFooterUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (!v || v.length > MAX_LINK_LENGTH) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && u.hostname.includes(".") ? v : null;
  } catch {
    return null;
  }
}

/** Any stored value -> only known keys with valid https URLs. Never throws; an empty result is null. */
export function cleanFooterLinks(raw: unknown): FooterLinks | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: FooterLinks = {};
  for (const k of FOOTER_LINK_KEYS) {
    const v = cleanFooterUrl((raw as Record<string, unknown>)[k]);
    if (v) out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

/** "https://www.admizzeducation.com/en" -> "admizzeducation.com" (the text shown for the website link). */
export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./i, "");
  } catch {
    return url;
  }
}
