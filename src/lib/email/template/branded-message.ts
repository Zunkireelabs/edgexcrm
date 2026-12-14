// The fixed branded layout for one-off emails sent from a company's NO-REPLY address: logo header, a thin colour bar, the
// message the person typed, and a plain two-line footer. Pure (no network, no database, no server-only imports), so the
// server builds the real email with it AND the browser builds the in-pop-up frame and the Preview from the very same pieces:
// what you see is what is sent.
//
// Reuses the safety helpers of the notification layout (notify/base-layout.ts): every brand value is HTML-escaped, a logo must be
// an https URL, colours must be plain hex. Only `bodyHtml` is inserted as-is, because it is the rich text the person typed.

import { DEFAULT_COLOR, FONT, escapeHtml, safeLogoUrl } from "../notify/base-layout";
import { toPlain } from "./to-plain";
import { SOCIAL_KEYS, SOCIAL_LABELS, cleanFooterLinks, hostOf, type FooterLinks } from "./footer-links";

export interface BrandedBrand {
  /** Company name: footer line 1, logo alt text, and the plain wordmark when there is no logo. */
  name: string;
  /** Header logo (https only). Without a valid one the name is shown as a wordmark. */
  logoUrl: string | null;
  /** Main colour (#RRGGBB): colour bar and footer. Anything else falls back to the default blue. */
  color: string | null;
  /** Accent (#RRGGBB): the short tab in the colour bar and the footer link. None when empty or invalid. */
  accent: string | null;
  /** The address in "Have questions? Get in touch or email …". The line is left out when this is empty or not an email. */
  helpEmail: string | null;
  /** Footer links (EDGEX-212): website, social profiles, Privacy, Terms. Cleaned again here (https only). None = today's footer. */
  links?: FooterLinks | null;
  /** Base URL of the hosted social icons (https only, e.g. https://app/email/social). null/absent = text links instead of icons. */
  iconBase?: string | null;
  /**
   * EDGEX-237: "education" = the new footer wording (education_consultancy tenants). Anything else, or missing = "classic":
   * today's footer ("Need help? Write to …", mailing address in the reply footer). Set server-side from the tenant's industry.
   */
  footerStyle?: "education" | "classic";
}

const TEXT_COLOR = "#1A1A2E";
const HEX6 = /^#[0-9a-fA-F]{6}$/;
const HEX3 = /^#[0-9a-fA-F]{3}$/;
const EMAIL = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/;

/** "#abc" -> "#AABBCC"; a valid "#RRGGBB" as-is (upper-cased); anything else null. Only these may reach a style attribute. */
export function normalizeHex(color: string | null | undefined): string | null {
  if (!color) return null;
  const c = color.trim();
  if (HEX6.test(c)) return c.toUpperCase();
  if (HEX3.test(c)) return ("#" + c.slice(1).split("").map((x) => x + x).join("")).toUpperCase();
  return null;
}

/** Relative luminance 0..1 of a "#RRGGBB" colour. */
function luminance(hex: string): number {
  const n = parseInt(hex.slice(1), 16);
  const lin = (v: number) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}

/** White text on a dark colour, near-black on a light one, so the footer stays readable whatever colour the company picks. */
function readableOn(bg: string): { text: string; muted: string; light: boolean } {
  const dark = luminance(bg) <= 0.4;
  return dark ? { text: "#FFFFFF", muted: "#D5DBF7", light: false } : { text: "#111827", muted: "#374151", light: true };
}

function colors(brand: BrandedBrand): { color: string; accent: string | null } {
  return { color: normalizeHex(brand.color) ?? DEFAULT_COLOR.toUpperCase(), accent: normalizeHex(brand.accent) };
}

/** The header (logo) and the colour bar under it, as table rows. */
export function brandedHeaderRows(brand: BrandedBrand): string {
  const { color, accent } = colors(brand);
  const name = escapeHtml(brand.name);
  const logo = safeLogoUrl(brand.logoUrl);
  const mark = logo
    ? `<img src="${escapeHtml(logo)}" alt="${name}" height="56" style="display:block;border:0;outline:none;text-decoration:none;height:56px;width:auto;max-width:260px">`
    : `<span style="font-family:${FONT};font-size:22px;line-height:28px;font-weight:700;color:${color}">${name}</span>`;
  const bar = accent
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tr><td width="72" height="5" bgcolor="${accent}" style="background:${accent};height:5px;line-height:5px;font-size:0">&nbsp;</td><td height="5" bgcolor="${color}" style="background:${color};height:5px;line-height:5px;font-size:0">&nbsp;</td></tr></table>`
    : `<div style="height:5px;line-height:5px;font-size:0;background:${color}">&nbsp;</div>`;
  return (
    `<tr><td class="pad" style="padding:22px 32px;background:#ffffff">${mark}</td></tr>` +
    `<tr><td style="padding:0;background:${color}">${bar}</td></tr>`
  );
}

/** The help address when it is a valid email, else null (the same rule everywhere in the footers). */
export function validHelpEmail(helpEmail: string | null | undefined): string | null {
  return helpEmail && EMAIL.test(helpEmail.trim()) ? helpEmail.trim() : null;
}

/** "https://admizzeducation.com/" -> "www.admizzeducation.com"; a host that already starts with www. is not doubled. */
export function websiteText(url: string): string {
  return `www.${hostOf(url)}`;
}

/**
 * THE footer body (EDGEX-237), shared by the template gallery footer (render.ts) and the company email footer
 * (brandedFooterRows) so the two can never drift. Centred, top to bottom, every line only when it has something to show:
 *   Have questions? Get in touch or email <help>.   /   www.<host>   /   Follow us on:   /   icons   /
 *   Privacy Policy | Terms of Service   /   "You received this email because you're in touch with <Company> about studying abroad."
 * The caller draws the company name above it. Social icons are 24px PNGs in a table (no flexbox / SVG / background-image);
 * without a hosted https icon base the networks are plain text links. The mailing address is deliberately NOT here
 * (Hardik's decision, EDGEX-237); only the Outreach unsubscribe line (src/lib/email/outbound/) keeps it.
 */
export function footerBody(
  brand: Pick<BrandedBrand, "name" | "links" | "iconBase" | "helpEmail">,
  on: { muted: string; light: boolean },
  link: string,
): string {
  const links = cleanFooterLinks(brand.links);
  const help = validHelpEmail(brand.helpEmail);
  const company = escapeHtml(brand.name);
  const ta = ";text-align:center";
  let out = "";
  if (help) {
    out += `<div style="margin-top:4px;font-size:13px;line-height:19px;color:${on.muted}${ta}">Have questions? Get in touch or email <a href="mailto:${escapeHtml(help)}" style="color:${link};text-decoration:underline">${escapeHtml(help)}</a>.</div>`;
  }
  if (links?.website) {
    out += `<div style="margin-top:4px;font-size:13px;line-height:19px${ta}"><a href="${escapeHtml(links.website)}" style="color:${link};text-decoration:underline">${escapeHtml(websiteText(links.website))}</a></div>`;
  }
  const socials = links ? SOCIAL_KEYS.filter((k) => links[k]) : [];
  if (links && socials.length) {
    out += `<div style="margin-top:14px;font-size:12px;line-height:18px;color:${on.muted}${ta}">Follow us on:</div>`;
    const base = brand.iconBase && /^https:\/\/[^\s"'<>]+$/i.test(brand.iconBase) ? brand.iconBase.replace(/\/+$/, "") : null;
    if (base) {
      const file = (k: string) => `${base}/${k}${on.light ? "-dark" : ""}.png`;
      out += `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin-top:6px;margin-left:auto;margin-right:auto"><tr>${socials
        .map((k, i) => `<td style="padding-right:${i === socials.length - 1 ? 0 : 10}px"><a href="${escapeHtml(links[k]!)}" style="text-decoration:none"><img src="${escapeHtml(file(k))}" width="24" height="24" alt="${SOCIAL_LABELS[k]}" style="display:block;border:0;outline:none;text-decoration:none;width:24px;height:24px"></a></td>`)
        .join("")}</tr></table>`;
    } else {
      out += `<div style="margin-top:6px;font-size:13px;line-height:19px;color:${on.muted}${ta}">${socials
        .map((k) => `<a href="${escapeHtml(links[k]!)}" style="color:${link};text-decoration:underline">${SOCIAL_LABELS[k]}</a>`)
        .join(" &nbsp;&middot;&nbsp; ")}</div>`;
    }
  }
  const legal = links
    ? [
        links.privacy ? `<a href="${escapeHtml(links.privacy)}" style="color:${on.muted};text-decoration:underline">Privacy Policy</a>` : "",
        links.terms ? `<a href="${escapeHtml(links.terms)}" style="color:${on.muted};text-decoration:underline">Terms of Service</a>` : "",
      ].filter(Boolean)
    : [];
  if (legal.length) out += `<div style="margin-top:14px;font-size:12px;line-height:18px;color:${on.muted}${ta}">${legal.join(" &nbsp;|&nbsp; ")}</div>`;
  out += `<div style="margin-top:10px;font-size:11px;line-height:16px;color:${on.muted}${ta}">You received this email because you're in touch with ${company} about studying abroad.</div>`;
  return out;
}

/** The same footer body as plain-text lines, in the same order (for a text/plain part). Company name line not included. */
export function footerBodyText(brand: Pick<BrandedBrand, "name" | "links" | "helpEmail">): string[] {
  const links = cleanFooterLinks(brand.links);
  const help = validHelpEmail(brand.helpEmail);
  const lines: string[] = [];
  if (help) lines.push(`Have questions? Get in touch or email ${help}.`);
  if (links?.website) lines.push(websiteText(links.website));
  const socials = links ? SOCIAL_KEYS.filter((k) => links[k]) : [];
  if (links && socials.length) {
    lines.push("Follow us on:");
    for (const k of socials) lines.push(`${SOCIAL_LABELS[k]}: ${links[k]}`);
  }
  if (links?.privacy) lines.push(`Privacy Policy: ${links.privacy}`);
  if (links?.terms) lines.push(`Terms of Service: ${links.terms}`);
  lines.push(`You received this email because you're in touch with ${brand.name} about studying abroad.`);
  return lines;
}

/**
 * CLASSIC footer (every industry except education_consultancy; byte-identical to before EDGEX-237). The footer's link block (EDGEX-212), only what is filled in: a row of social icons (each an <a> around a 24px PNG, in a table:
 * no flexbox, SVG or background-image), the website as text, then "Privacy Policy | Terms of Service". Without a hosted https icon
 * base the networks are plain text links. Returns "" when there is nothing to show, so an empty setup is byte-for-byte today's footer.
 */
function classicFooterLinksBlock(brand: Pick<BrandedBrand, "links" | "iconBase">, on: { muted: string; light: boolean }, link: string, align: "left" | "center" = "left"): string {
  const links = cleanFooterLinks(brand.links);
  if (!links) return "";
  const base = brand.iconBase && /^https:\/\/[^\s"'<>]+$/i.test(brand.iconBase) ? brand.iconBase.replace(/\/+$/, "") : null;
  const socials = SOCIAL_KEYS.filter((k) => links[k]);
  const center = align === "center";
  const ta = center ? ";text-align:center" : "";
  let out = "";
  if (socials.length) {
    if (base) {
      const file = (k: string) => `${base}/${k}${on.light ? "-dark" : ""}.png`;
      out += `<table role="presentation" cellpadding="0" cellspacing="0" border="0"${center ? ' align="center"' : ""} style="margin-top:14px${center ? ";margin-left:auto;margin-right:auto" : ""}"><tr>${socials
        .map((k, i) => `<td style="padding-right:${i === socials.length - 1 ? 0 : 10}px"><a href="${escapeHtml(links[k]!)}" style="text-decoration:none"><img src="${escapeHtml(file(k))}" width="24" height="24" alt="${SOCIAL_LABELS[k]}" style="display:block;border:0;outline:none;text-decoration:none;width:24px;height:24px"></a></td>`)
        .join("")}</tr></table>`;
    } else {
      out += `<div style="margin-top:12px;font-size:13px;line-height:19px;color:${on.muted}${ta}">${socials
        .map((k) => `<a href="${escapeHtml(links[k]!)}" style="color:${link};text-decoration:underline">${SOCIAL_LABELS[k]}</a>`)
        .join(" &nbsp;&middot;&nbsp; ")}</div>`;
    }
  }
  if (links.website) {
    out += `<div style="margin-top:12px;font-size:13px;line-height:19px${ta}"><a href="${escapeHtml(links.website)}" style="color:${link};text-decoration:underline">${escapeHtml(hostOf(links.website))}</a></div>`;
  }
  const legal = [
    links.privacy ? `<a href="${escapeHtml(links.privacy)}" style="color:${on.muted};text-decoration:underline">Privacy Policy</a>` : "",
    links.terms ? `<a href="${escapeHtml(links.terms)}" style="color:${on.muted};text-decoration:underline">Terms of Service</a>` : "",
  ].filter(Boolean);
  if (legal.length) out += `<div style="margin-top:12px;font-size:12px;line-height:18px;color:${on.muted}${ta}">${legal.join(" &nbsp;|&nbsp; ")}</div>`;
  return out;
}

/** CLASSIC two-line footer, as one table row: the company name, and "Need help? Write to <address>" when there is one. */
function classicFooterRows(brand: BrandedBrand): string {
  const { color, accent } = colors(brand);
  const on = readableOn(color);
  const name = escapeHtml(brand.name);
  const help = brand.helpEmail && EMAIL.test(brand.helpEmail.trim()) ? brand.helpEmail.trim() : null;
  // The accent only colours the link when the footer is dark (a yellow link on a light footer would be unreadable).
  const link = accent && !on.light ? accent : on.text;
  const helpLine = help
    ? `<div style="margin-top:3px;font-size:13px;line-height:19px;color:${on.muted}">Need help? Write to <a href="mailto:${escapeHtml(help)}" style="color:${link};text-decoration:underline">${escapeHtml(help)}</a></div>`
    : "";
  return (
    `<tr><td class="pad" align="center" bgcolor="${color}" style="padding:22px 32px;background:${color};font-family:${FONT};text-align:center">` +
    `<div style="font-size:14.5px;line-height:20px;font-weight:700;color:${on.text}">${name}</div>${helpLine}${classicFooterLinksBlock(brand, on, link, "center")}</td></tr>`
  );
}

/** The company-email footer, as one table row (education tenants: the company name, then the shared footer body). */
export function brandedFooterRows(brand: BrandedBrand): string {
  // EDGEX-237: the new wording is for education_consultancy only; anything else (or no field) keeps today's footer exactly.
  if (brand.footerStyle !== "education") return classicFooterRows(brand);
  const { color, accent } = colors(brand);
  const on = readableOn(color);
  const name = escapeHtml(brand.name);
  // The accent only colours the link when the footer is dark (a yellow link on a light footer would be unreadable).
  const link = accent && !on.light ? accent : on.text;
  return (
    `<tr><td class="pad" align="center" bgcolor="${color}" style="padding:22px 32px;background:${color};font-family:${FONT};text-align:center">` +
    `<div style="font-size:14.5px;line-height:20px;font-weight:700;color:${on.text}">${name}</div>${footerBody(brand, on, link)}</td></tr>`
  );
}

const table = (rows: string) =>
  `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">${rows}</table>`;

/** Header + colour bar as a stand-alone fragment (the fixed top of the frame in the New email pop-up). */
export function brandedHeaderHtml(brand: BrandedBrand): string {
  return table(brandedHeaderRows(brand));
}

/** Footer as a stand-alone fragment (the fixed bottom of the frame in the New email pop-up). */
export function brandedFooterHtml(brand: BrandedBrand): string {
  return table(brandedFooterRows(brand));
}

/** The complete email: header, the typed message, footer. `bodyHtml` is used as-is. */
export function renderBrandedMessage(input: { bodyHtml: string; brand: BrandedBrand; title?: string }): string {
  const { brand } = input;
  const { color } = colors(brand);
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="color-scheme" content="light">
<title>${escapeHtml(input.title ?? brand.name)}</title>
<style>
.msg p{margin:0 0 12px}.msg ul,.msg ol{margin:0 0 12px;padding-left:22px}.msg a{color:${color}}
@media only screen and (max-width:620px){.pad{padding-left:20px!important;padding-right:20px!important}}
</style>
</head>
<body style="margin:0;padding:0;background:#EEF0F3">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#EEF0F3"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border-collapse:collapse">
${brandedHeaderRows(brand)}
<tr><td class="msg pad" style="padding:24px 32px;background:#ffffff;font-family:${FONT};font-size:15px;line-height:24px;color:${TEXT_COLOR}">${input.bodyHtml}</td></tr>
${brandedFooterRows(brand)}
</table>
</td></tr></table>
</body>
</html>`;
}


// ── The light look for REPLIES ─────────────────────────────────────────────────────────────────────────────────────────────────
// A reply is a conversation, not an announcement: a small logo top-left, the message the person typed, their signature (initials,
// name, company) and one thin footer line. No banner, heading, button or colour bar. Same safety rules as above (https logo, hex
// colours, every brand value escaped; only `bodyHtml` goes in as-is). The pop-up draws the top and the bottom from these same
// pieces around the editor, so what you see is what is sent.

const MUTED = "#6B7280";
const initialsOf = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("");

export interface BrandedReplyInput {
  bodyHtml: string;
  brand: BrandedBrand;
  /** The logged-in staff member who sends. null/empty = no display name: "The {company} team", no initials badge. */
  senderName: string | null;
  /** Kept for callers; no longer printed in the footer (EDGEX-237). */
  mailingAddress?: string | null;
  title?: string;
}

/** Logo-only header (small, no bar) as a table row. */
export function brandedReplyHeaderRows(brand: BrandedBrand): string {
  const { color } = colors(brand);
  const name = escapeHtml(brand.name);
  const logo = safeLogoUrl(brand.logoUrl);
  const mark = logo
    ? `<img src="${escapeHtml(logo)}" alt="${name}" height="32" style="display:block;border:0;outline:none;text-decoration:none;height:32px;width:auto;max-width:180px">`
    : `<span style="font-family:${FONT};font-size:17px;line-height:24px;font-weight:700;color:${color}">${name}</span>`;
  return `<tr><td class="pad" style="padding:20px 32px 4px;background:#ffffff">${mark}</td></tr>`;
}

/** Signature block + thin footer as table rows (the part under the typed message). */
export function brandedReplyTailRows(input: Pick<BrandedReplyInput, "brand" | "senderName" | "mailingAddress">): string {
  const { brand } = input;
  const { color } = colors(brand);
  const company = escapeHtml(brand.name);
  const person = input.senderName?.trim() || "";
  const sig = person
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td width="36" valign="middle"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td width="36" height="36" align="center" valign="middle" bgcolor="${color}" style="width:36px;height:36px;background:${color};border-radius:18px;color:#ffffff;font-family:${FONT};font-size:13px;font-weight:bold;line-height:36px">${escapeHtml(initialsOf(person))}</td></tr></table></td><td valign="middle" style="padding-left:12px;font-family:${FONT};font-size:13px;line-height:19px;color:${MUTED}"><div style="font-size:14px;font-weight:bold;color:${TEXT_COLOR}">${escapeHtml(person)}</div>${company}</td></tr></table>`
    : `<div style="font-family:${FONT};font-size:14px;line-height:22px;color:${TEXT_COLOR}">The ${company} team</div>`;
  const help = validHelpEmail(brand.helpEmail);
  // EDGEX-237: education tenants no longer print the mailing address in the reply footer (the field stays in the types / API);
  // every other industry keeps it exactly as before.
  const edu = brand.footerStyle === "education";
  const address = !edu && input.mailingAddress?.trim() ? escapeHtml(input.mailingAddress.trim()) : "";
  const parts = [company, help ? `<a href="mailto:${escapeHtml(help)}" style="color:${MUTED};text-decoration:underline">${escapeHtml(help)}</a>` : "", address].filter(Boolean);
  return (
    `<tr><td class="pad" style="padding:4px 32px 20px;background:#ffffff">${sig}</td></tr>` +
    `<tr><td class="pad" style="padding:0 32px 22px;background:#ffffff"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td style="border-top:1px solid #E5E7EB;padding-top:12px;font-family:${FONT};font-size:12px;line-height:18px;color:${MUTED}">${parts.join(" &middot; ")}</td></tr></table></td></tr>`
  );
}

export function brandedReplyHeaderHtml(brand: BrandedBrand): string {
  return table(brandedReplyHeaderRows(brand));
}
export function brandedReplyTailHtml(input: Pick<BrandedReplyInput, "brand" | "senderName" | "mailingAddress">): string {
  return table(brandedReplyTailRows(input));
}

/** The complete light reply: `{ html, text }`. `bodyHtml` is used as-is. */
export function renderBrandedReply(input: BrandedReplyInput): { html: string; text: string } {
  const { brand } = input;
  const { color } = colors(brand);
  const html = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="color-scheme" content="light">
<title>${escapeHtml(input.title ?? brand.name)}</title>
<style>
.msg p{margin:0 0 12px}.msg ul,.msg ol{margin:0 0 12px;padding-left:22px}.msg a{color:${color}}
@media only screen and (max-width:620px){.pad{padding-left:20px!important;padding-right:20px!important}}
</style>
</head>
<body style="margin:0;padding:0;background:#ffffff">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#ffffff"><tr><td align="center" style="padding:0">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#ffffff;border-collapse:collapse">
${brandedReplyHeaderRows(brand)}
<tr><td class="msg pad" style="padding:16px 32px 20px;background:#ffffff;font-family:${FONT};font-size:15px;line-height:24px;color:${TEXT_COLOR}">${input.bodyHtml}</td></tr>
${brandedReplyTailRows(input)}
</table>
</td></tr></table>
</body>
</html>`;
  const help = validHelpEmail(brand.helpEmail) ?? "";
  const person = input.senderName?.trim() || "";
  const text = [
    toPlain(input.bodyHtml),
    "",
    person ? `${person}\n${brand.name}` : `The ${brand.name} team`,
    "",
    "--",
    [brand.name, help, brand.footerStyle === "education" ? "" : (input.mailingAddress?.trim() ?? "")].filter(Boolean).join(" · "),
  ].join("\n");
  return { html, text };
}
