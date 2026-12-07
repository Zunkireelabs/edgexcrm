// ONE pure renderer for the ready-made emails, used by the browser (Preview + the live email in the pop-up) AND the server
// (the real send), so what you see is what is sent. No network, no database, no server-only imports.
//
// Email-safe by construction: tables + inline styles only; NO svg and NO data: URIs; every image is an absolute https://
// PNG (the public next/og asset route); journey dots, checkboxes, date tile and initials badge are <td> cells with a bgcolor
// and a fixed size. Nothing internal (lead/student ids, stages, tags, notes) ever goes in: the renderer only receives the
// words, the brand and four study facts.

import { escapeHtml, safeLogoUrl } from "@/lib/email/notify/base-layout";
import { normalizeHex, footerLinksBlock, brandedFooterLinksText } from "@/lib/email/template/branded-message";
import { toPlain } from "@/lib/email/template/to-plain";
import type { FooterLinks } from "@/lib/email/template/footer-links";
import { ICON_IN_CIRCLE } from "@/lib/email/assets/email-asset-params";
import type { DesignId, IconName } from "./templates";

export interface TemplateBrand {
  name: string;
  logoUrl: string | null;
  color: string | null;
  accent: string | null;
  helpEmail: string | null;
  mailingAddress: string | null;
  /** Absolute origin of this app (https://…), where the public PNG route lives. Images are left out without a valid one. */
  assetBase: string | null;
  /** Footer links + the https base of the hosted social icons (EDGEX-212). Absent / null = today's footer. */
  links?: FooterLinks | null;
  iconBase?: string | null;
}

export interface TemplateContent {
  eyebrow: string;
  heading: string;
  bodyHtml: string;
  ctaLabel: string;
  /** https:// or mailto: only (checked by the server). No label or no url = no button. */
  ctaUrl: string;
  signoff: string;
  preheader: string;
  /** Placeholder-free preview line used instead of `preheader` when it has a placeholder without a value. */
  preheaderFallback?: string;
}

export interface TemplateFacts { university?: string | null; country?: string | null; course?: string | null; intake?: string | null }

export interface RenderInput {
  design: DesignId;
  content: TemplateContent;
  brand: TemplateBrand;
  facts: TemplateFacts;
  /** Journey steps done (0..4) or null for no journey panel. */
  step: number | null;
  showFacts: boolean;
  icon: IconName | null;
  banner: boolean;
  /** The person who sends (the logged-in staff member). name null = no display name: "The {company} team", no initials badge. */
  sender: { name: string | null };
  /** {{placeholder}} values. Unknown / empty ones are reported in `unresolved` and left as they are. */
  values: Record<string, string | null | undefined>;
  /** Preview only: mark the editable words with data-edit attributes (never set when sending). */
  editable?: boolean;
}

export interface RenderedTemplate {
  html: string;
  text: string;
  /** {{placeholders}} the lead has no value for. */
  unresolved: string[];
  /** [[fill-in]] markers still in the words: staff must replace them before sending. */
  fillIns: string[];
}

const F = "Arial, Helvetica, sans-serif";
const SERIF = "Georgia, 'Times New Roman', serif";
const TXT = "#1B2133", MUTED = "#6B7385", LINE = "#E6E8EF", GREY = "#D6DAE5";
const PH = /\{\{\s*(\w+)\s*\}\}/g;

const FILL = /\[\[\s*([^\]]{1,60}?)\s*\]\]/g;
/** Names of the [[fill-in]] markers in a string, e.g. "deadline". */
export function fillInsIn(s: string): string[] {
  return [...new Set([...s.matchAll(FILL)].map((m) => m[1].trim()))];
}

export const PLACEHOLDER_NAMES = ["first_name", "last_name", "university", "course", "country", "intake", "counselor", "company"] as const;

/** Names of the {{placeholders}} in a string that have no value in `values`. */
export function unresolvedIn(s: string, values: Record<string, string | null | undefined>): string[] {
  const out = new Set<string>();
  for (const m of s.matchAll(PH)) if (!values[m[1]] || !String(values[m[1]]).trim()) out.add(m[1]);
  return [...out];
}

/** The parts of an email a {{placeholder}} can hide in, in reading order. The hidden preview line is NOT one of them. */
export const PART_LABELS = { subject: "Subject", eyebrow: "Label", heading: "Heading", body: "Message", cta: "Button text", signoff: "Sign-off" } as const;

/** Which placeholders have no value, and in which parts they still sit, e.g. [{ name: "university", where: ["Subject", "Heading"] }]. */
export function missingByPart(
  parts: { subject?: string; eyebrow?: string; heading?: string; body?: string; cta?: string; signoff?: string },
  values: Record<string, string | null | undefined>,
): { name: string; where: string[]; keys: string[] }[] {
  const out = new Map<string, { name: string; where: string[]; keys: string[] }>();
  for (const key of Object.keys(PART_LABELS) as (keyof typeof PART_LABELS)[]) {
    for (const name of unresolvedIn(parts[key] ?? "", values)) {
      const e = out.get(name) ?? { name, where: [], keys: [] };
      e.where.push(PART_LABELS[key]); e.keys.push(key);
      out.set(name, e);
    }
  }
  return [...out.values()];
}

type EmailParts = { subject?: string; eyebrow?: string; heading?: string; body?: string; cta?: string; signoff?: string };
/** Which [[fill-in]] markers are left, and in which parts, e.g. [{ name: "deadline", where: ["Message"], keys: ["body"] }]. */
export function fillInsByPart(parts: EmailParts): { name: string; where: string[]; keys: string[] }[] {
  const out = new Map<string, { name: string; where: string[]; keys: string[] }>();
  for (const key of Object.keys(PART_LABELS) as (keyof typeof PART_LABELS)[]) {
    for (const name of fillInsIn(parts[key] ?? "")) {
      const e = out.get(name) ?? { name, where: [], keys: [] };
      e.where.push(PART_LABELS[key]); e.keys.push(key);
      out.set(name, e);
    }
  }
  return [...out.values()];
}

/** Replace {{x}} with its value (HTML-escaped when `html`); unknown / empty ones stay as {{x}}. */
export function fillPlaceholders(s: string, values: Record<string, string | null | undefined>, html = false): string {
  return s.replace(PH, (m, k: string) => {
    const v = values[k];
    if (v == null || !String(v).trim()) return m;
    return html ? escapeHtml(String(v)) : String(v);
  });
}

function assetUrl(base: string | null, path: string, params: Record<string, string | number>): string | null {
  if (!base) return null;
  let origin: URL;
  try { origin = new URL(base); } catch { return null; }
  const local = origin.hostname === "localhost" || origin.hostname === "127.0.0.1";
  if (origin.protocol !== "https:" && !(local && origin.protocol === "http:")) return null;
  const q = Object.entries(params).map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&");
  return `${origin.origin}/api/public/email-assets/${path}?${q}`;
}
const hex6 = (c: string) => c.replace("#", "").toUpperCase();

function safeUrl(url: string): string | null {
  const u = url.trim();
  return /^https:\/\/[^\s"'<>]+$/i.test(u) || /^mailto:[^\s"'<>]+$/i.test(u) ? u : null;
}

export { toPlain } from "@/lib/email/template/to-plain";

const STEPS = ["Profile", "Applied", "Offer", "Visa", "Fly"];

export function renderTemplateEmail(input: RenderInput): RenderedTemplate {
  const { design, brand, values } = input;
  const color = normalizeHex(brand.color) ?? "#0D1475";
  const accent = normalizeHex(brand.accent) ?? "#F2C230";
  const tint = "#EEF0FA";
  const accentSoft = "#FFF4CC";
  const on = !!input.editable;
  const name = escapeHtml(brand.name);
  const ed = (f: string) => (on ? ` data-edit="${f}" contenteditable="true" spellcheck="true"` : "");

  // Every word that can contain a placeholder, filled with the values (escaped); what is still missing is reported.
  const c = input.content;
  // The hidden preview line (preheader) is NOT counted: staff cannot see or edit it, so it must never block Send.
  const everything = [c.eyebrow, c.heading, c.bodyHtml, c.ctaLabel, c.signoff].join(" ");
  const needed = [...everything.matchAll(PH)].map((m) => m[1]);
  const unresolved = [...new Set(needed.filter((k) => !values[k] || !String(values[k]).trim()))];
  const t = (s: string) => escapeHtml(fillPlaceholders(s, values));
  const eyebrow = t(c.eyebrow), heading = t(c.heading), ctaLabel = t(c.ctaLabel), signoff = t(c.signoff);
  const bodyHtml = fillPlaceholders(c.bodyHtml, values, true);
  // Preview line: the filled one when all of its placeholders have values, else the placeholder-free fallback; never "{{" or a gap.
  const preheaderFilled = unresolvedIn(c.preheader, values).length === 0 ? fillPlaceholders(c.preheader, values) : fillPlaceholders(c.preheaderFallback ?? "", values);
  const preheader = /\{\{/.test(preheaderFilled) ? "" : escapeHtml(preheaderFilled).replace(/\s{2,}/g, " ").trim();
  const ctaUrl = c.ctaUrl ? safeUrl(c.ctaUrl) : null;
  const hasCta = !!ctaLabel.trim() && !!ctaUrl;

  const img = (path: string, params: Record<string, string | number>) => assetUrl(brand.assetBase, path, params);
  const iconImg = (size: number, fg: string) => {
    if (!input.icon) return null;
    return img("icon", { name: input.icon, fg: hex6(fg), size });
  };

  const logoUrl = safeLogoUrl(brand.logoUrl);
  // The logo keeps its own proportions: a height, width auto, a max-width, and NO width attribute that could stretch it.
  const logo = (h: number, maxW: number) =>
    logoUrl ? `<img src="${escapeHtml(logoUrl)}" alt="${name}" height="${h}" style="display:block;height:${h}px;width:auto;max-width:${maxW}px;border:0;outline:none">` : "";
  const wordmark = `<span style="font-family:${F};font-size:16px;font-weight:bold;color:#10173A">${name}</span>`;
  const head = (padX = 40, border = true, center = false) =>
    `<tr><td class="px"${center ? ' align="center"' : ""} style="padding:22px ${padX}px 18px;${border ? "border-bottom:1px solid #EEF0F4" : ""}"><table role="presentation" cellpadding="0" cellspacing="0" border="0"${center ? ' align="center"' : ""}><tr><td>${logoUrl ? logo(44, 220) : wordmark}</td></tr></table></td></tr>`;

  const icon = (bg: string, fg: string, size = 56, align: "left" | "center" = "left") => {
    const px = Math.round(size * ICON_IN_CIRCLE);
    const src = iconImg(px, fg);
    if (!src) return "";
    return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="${align}" style="margin:${align === "center" ? "0 auto 16px" : "0 0 16px"}"><tr><td width="${size}" height="${size}" align="center" valign="middle" bgcolor="${bg}" style="width:${size}px;height:${size}px;background:${bg};border-radius:${size / 2}px"><img src="${src}" width="${px}" height="${px}" alt="" style="display:block;border:0;margin:0 auto"></td></tr></table><div style="clear:both;font-size:0;line-height:0">&nbsp;</div>`;
  };
  const hero = (() => {
    if (!input.banner || !input.icon) return "";
    const src = img("banner", { icon: input.icon, color: hex6(color), accent: hex6(accent) });
    return src ? `<tr><td style="padding:0;font-size:0;line-height:0"><img src="${src}" width="600" alt="" style="display:block;width:100%;max-width:600px;height:auto;border:0"></td></tr>` : "";
  })();
  const showHero = hero !== "";

  // While WRITING (editable), a button label with no link still shows: dotted outline, editable label, and a note. It is never
  // sent or previewed that way: no link means no button there.
  const ctaDraft = on && !!ctaLabel.trim() && !ctaUrl;
  const ctaNote = `<div style="clear:both;margin:-8px 0 20px;font-family:${F};font-size:12px;line-height:17px;color:#8A8F9C">Add a button link below, or this button won&#39;t be sent.</div>`;
  const btn = (bg: string, fg: string, align: "left" | "center" = "left") =>
    ctaDraft
      ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="${align}" style="margin:6px ${align === "center" ? "auto" : "0"} 22px"><tr><td style="border:2px dotted ${color};border-radius:8px"><a href="#" style="display:inline-block;padding:11px 22px;font-family:${F};font-size:14px;font-weight:bold;color:${color};text-decoration:none;border-radius:8px"${ed("cta")}>${ctaLabel}</a></td></tr></table>${ctaNote}`
      :
    !hasCta ? "" :
    `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="${align}" style="margin:6px ${align === "center" ? "auto" : "0"} 22px"><tr><td bgcolor="${bg}" style="background:${bg};border-radius:8px"><a href="${escapeHtml(ctaUrl as string)}" style="display:inline-block;padding:13px 24px;font-family:${F};font-size:14px;font-weight:bold;color:${fg};text-decoration:none;border-radius:8px"${ed("cta")}>${ctaLabel}</a></td></tr></table><div style="clear:both;line-height:0;font-size:0">&nbsp;</div>`;

  const dot = (i: number, done: number) => {
    const d = i < done, cur = i === done;
    const size = d ? 26 : 22;
    const bg = d ? color : cur ? accent : "#ffffff";
    const fg = d ? "#ffffff" : cur ? color : "#9AA1B2";
    const border = d ? "" : cur ? `border:3px solid ${accentSoft};` : `border:2px solid ${GREY};`;
    return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center"><tr><td width="${size}" height="${size}" align="center" valign="middle" bgcolor="${bg}" style="width:${size}px;height:${size}px;background:${bg};color:${fg};font-family:${F};font-size:12px;font-weight:bold;line-height:${size}px;border-radius:${size / 2}px;${border}">${d ? "&#10003;" : i + 1}</td></tr></table>`;
  };
  const trackRow = (done: number) => {
    const cells: string[] = [];
    STEPS.forEach((s, i) => {
      const isDone = i < done, cur = i === done;
      cells.push(`<td width="40" align="center" valign="top" style="width:40px;font-family:${F}">${dot(i, done)}<div style="margin-top:6px;font-size:11.5px;line-height:14px;white-space:nowrap;color:${cur ? color : isDone ? TXT : "#9AA1B2"};font-weight:${cur || isDone ? "bold" : "normal"}">${s}</div></td>`);
      if (i < STEPS.length - 1) // narrow phones: the connector cells keep a minimum width, so the lines between the dots never disappear
      cells.push(`<td width="12" valign="top" style="min-width:12px;padding-top:12px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td height="2" bgcolor="${i < done ? color : GREY}" style="height:2px;line-height:2px;font-size:0;background:${i < done ? color : GREY}">&nbsp;</td></tr></table></td>`);
    });
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>${cells.join("")}</tr></table>`;
  };
  const factRows: [string, string][] = input.showFacts
    ? ([["University", input.facts.university], ["Country", input.facts.country], ["Course", input.facts.course], ["Intake", input.facts.intake]] as [string, string | null | undefined][])
        .filter(([, v]) => v && String(v).trim())
        .map(([l, v]) => [l, escapeHtml(String(v))])
    : [];
  const factGrid = () => {
    const cell = ([l, v]: [string, string]) => `<td width="50%" valign="top" style="padding:10px 14px;font-family:${F}"><div style="font-size:11px;letter-spacing:.8px;text-transform:uppercase;color:${MUTED};font-weight:bold">${l}</div><div style="font-size:14px;line-height:20px;color:${TXT};font-weight:bold;margin-top:2px">${v}</div></td>`;
    const rows: string[] = [];
    for (let i = 0; i < factRows.length; i += 2) rows.push(`<tr>${cell(factRows[i])}${factRows[i + 1] ? cell(factRows[i + 1]) : "<td></td>"}</tr>`);
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${rows.join("")}</table>`;
  };
  const status = () => {
    const hasT = input.step != null, hasF = factRows.length > 0;
    if (!hasT && !hasF) return "";
    return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 28px;border:1px solid ${LINE};border-radius:12px;border-collapse:separate"><tr><td style="padding:16px 16px ${hasF ? 14 : 16}px;font-family:${F}"><div style="font-size:11px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;color:${color};margin:0 0 14px">Your application</div>${hasT ? trackRow(input.step as number) : ""}</td></tr>${hasF ? `<tr><td style="border-top:1px solid ${LINE};padding:4px 2px">${factGrid()}</td></tr>` : ""}</table>`;
  };

  const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("");
  const sig = () => {
    const cn = input.sender.name?.trim();
    const signoffP = signoff.trim() ? `<p style="margin:6px 0 ${cn ? 10 : 2}px"${ed("signoff")}>${signoff}</p>` : "";
    if (!cn) return `${signoffP}<p style="margin:0 0 8px;font-family:${F};font-size:15px;line-height:24px;color:${TXT}">The ${name} team</p>`;
    // The company name is never put in the person slot: a person (the sender) on line 1, the company on line 2.
    const badge = `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:2px 0 8px"><tr><td width="46" valign="middle"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td width="46" height="46" align="center" valign="middle" bgcolor="${color}" style="width:46px;height:46px;background:${color};border-radius:23px;color:#ffffff;font-family:${F};font-size:15px;font-weight:bold;line-height:46px">${escapeHtml(initials(cn))}</td></tr></table></td><td valign="middle" style="padding-left:14px;font-family:${F};font-size:13px;line-height:20px;color:${MUTED}"><div style="font-size:15px;font-weight:bold;color:${TXT}">${escapeHtml(cn)}</div>${name}</td></tr></table>`;
    return `${signoffP}${badge}`;
  };
  const content = (cta: [string, string, ("left" | "center")?]) =>
    `<div${ed("body")}>${bodyHtml}</div>${btn(cta[0], cta[1], cta[2] ?? "left")}${status()}${sig()}`;

  const help = brand.helpEmail && /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(brand.helpEmail.trim()) ? brand.helpEmail.trim() : null;
  const foot = (kind: "light" | "dark" = "light", _legacyAlign?: "left" | "center") => {
    const align = "center"; // one centred block (EDGEX-212): name, address, help line, links, note
    const dark = kind === "dark";
    const tc = dark ? "#D5DBF7" : MUTED, hc = dark ? "#ffffff" : TXT, lc = dark ? accent : color;
    const addr = brand.mailingAddress?.trim() ? `${escapeHtml(brand.mailingAddress.trim())}<br>` : "";
    const helpLine = help ? `<a href="mailto:${escapeHtml(help)}" style="color:${lc};text-decoration:none">${escapeHtml(help)}</a>` : "";
    return `<div style="font-family:${F};font-size:12px;line-height:19px;color:${tc};text-align:${align}"><div style="font-size:14px;font-weight:bold;color:${hc};margin-bottom:4px">${name}</div>${addr}${helpLine}${footerLinksBlock(brand, { muted: tc, light: !dark }, lc, align)}<div style="font-size:11px;margin-top:10px;color:${tc}">You received this because you are in touch with ${name} about studying abroad.</div></div>`;
  };

  const BODYTD = `font-family:${F};font-size:16px;line-height:26px;color:#3A4152`;
  const shell = (bg: string, inner: string) =>
    `${preheader ? `<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${preheader}&#8199;&#65279;&#847;&#8199;&#65279;&#847;</div>` : ""}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="${bg}" style="background:${bg}"><tr><td align="center" style="padding:28px 12px">${inner}</td></tr></table>`;
  const card = (style: string, rows: string) =>
    `<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;background:#ffffff;${style}">${rows}</table>`;
  const eyebrowPill = eyebrow ? `<div style="margin:0 0 10px"><span style="display:inline-block;background:${tint};color:${color};font-family:${F};font-size:11px;font-weight:bold;letter-spacing:1px;text-transform:uppercase;padding:4px 10px;border-radius:999px"${ed("eyebrow")}>${eyebrow}</span></div>` : "";
  const colorBar = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr><td width="72" height="5" bgcolor="${accent}" style="background:${accent};font-size:0;line-height:0">&nbsp;</td><td height="5" bgcolor="${color}" style="background:${color};font-size:0;line-height:0">&nbsp;</td></tr></table>`;

  let inner = "";
  switch (design) {
    case "clean":
      inner = shell("#F3F4F7", card(`border:1px solid ${LINE};border-radius:12px`,
        `<tr><td height="4" bgcolor="${color}" style="height:4px;font-size:0;line-height:0;background:${color}"><table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr><td width="72" height="4" bgcolor="${accent}" style="background:${accent};font-size:0;line-height:0">&nbsp;</td></tr></table></td></tr>${head()}${hero}
         <tr><td class="px" style="padding:30px 40px 12px;${BODYTD}">${showHero ? "" : icon(accentSoft, color)}${eyebrowPill}<h1 style="margin:0 0 18px;font-family:${F};font-size:28px;line-height:35px;font-weight:bold;color:#10173A"${ed("heading")}>${heading}</h1>${content([color, "#ffffff"])}</td></tr>
         <tr><td class="px" style="padding:22px 40px 26px;background:#FAFAFC;border-top:1px solid #EEF0F4">${foot()}</td></tr>`));
      break;
    case "celebrate":
      inner = shell("#F3F4F7", card("border-radius:14px",
        `${head(40, false, true)}<tr><td class="px" align="center" bgcolor="${color}" style="background:${color};padding:36px 40px 34px;text-align:center">${icon(accent, color, 64, "center")}${eyebrow ? `<div style="font-family:${F};font-size:12px;font-weight:bold;letter-spacing:2px;text-transform:uppercase;color:${accent};margin:0 0 10px"${ed("eyebrow")}>${eyebrow}</div>` : ""}<h1 style="margin:0 0 18px;font-family:${SERIF};font-size:30px;line-height:38px;font-weight:normal;color:#ffffff"${ed("heading")}>${heading}</h1><table role="presentation" align="center" cellpadding="0" cellspacing="0" border="0"><tr><td width="56" height="3" bgcolor="${accent}" style="background:${accent};font-size:0;line-height:0">&nbsp;</td></tr></table></td></tr>
         <tr><td class="px" style="padding:32px 40px 12px;${BODYTD}">${content([accent, color])}</td></tr>
         <tr><td class="px" align="center" style="padding:22px 40px 26px;background:#FAFAFC;border-top:1px solid #EEF0F4">${foot("light", "center")}</td></tr>`));
      break;
    case "card":
      inner = shell(tint,
        card(`border-top:4px solid ${accent};border-radius:14px`,
          `${head(40, true, true)}${hero}<tr><td class="px" align="center" style="padding:28px 40px 0;text-align:center">${showHero ? "" : icon(accentSoft, color, 60, "center")}${eyebrow ? `<div style="font-family:${F};font-size:11px;font-weight:bold;letter-spacing:1.5px;text-transform:uppercase;color:${MUTED};margin:0 0 8px"${ed("eyebrow")}>${eyebrow}</div>` : ""}<h1 style="margin:0;font-family:${F};font-size:28px;line-height:35px;font-weight:bold;color:${color}"${ed("heading")}>${heading}</h1></td></tr>
           <tr><td class="px" style="padding:22px 44px 12px;${BODYTD}">${content([color, "#ffffff", "center"])}</td></tr>`) +
          `<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px"><tr><td align="center" style="padding:22px 20px 0">${foot("light", "center")}</td></tr></table>`);
      break;
    case "note":
      inner = shell("#FFFFFF",
        `<table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px"><tr><td class="px" style="padding:8px 24px;${BODYTD}"><p style="margin:0 0 14px;font-weight:bold;font-size:16px"${ed("heading")}>${heading}</p><div${ed("body")}>${bodyHtml}</div>${ctaDraft ? `<p style="margin:0 0 18px"><a href="#" style="color:${color};font-weight:bold;text-decoration:none;border:2px dotted ${color};border-radius:6px;padding:6px 10px"${ed("cta")}>${ctaLabel} →</a></p>${ctaNote}` : hasCta ? `<p style="margin:0 0 18px"><a href="${escapeHtml(ctaUrl as string)}" style="color:${color};font-weight:bold"${ed("cta")}>${ctaLabel} →</a></p>` : ""}${status()}${sig()}<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:18px;border-top:2px solid ${accent}"><tr><td style="padding:16px 0 0 0">${logoUrl ? `<div style="margin:0 0 10px">${logo(32, 180)}</div>` : ""}${foot()}</td></tr></table></td></tr></table>`);
      break;
    case "letter":
    default:
      inner = shell("#EEF0F3", card("",
        `${head(32, false)}<tr><td style="padding:0">${colorBar}</td></tr>${hero}
         <tr><td class="px" style="padding:28px 32px 12px;${BODYTD}">${showHero ? "" : icon(accentSoft, color, 48)}<h1 style="margin:0 0 16px;font-family:${F};font-size:26px;line-height:33px;font-weight:bold;color:${TXT}"${ed("heading")}>${heading}</h1>${content([color, "#ffffff"])}</td></tr>
         <tr><td class="px" bgcolor="${color}" style="background:${color};padding:24px 32px">${foot("dark")}</td></tr>`));
  }

  const html = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${name}</title><style>@media only screen and (max-width:620px){.px{padding-left:20px!important;padding-right:20px!important}}</style></head><body style="margin:0;padding:0">${inner}</body></html>`;

  const lines = [eyebrow ? toPlain(eyebrow).toUpperCase() : "", toPlain(heading), "", toPlain(bodyHtml)];
  if (input.step != null) lines.push("", "Your application: " + STEPS.map((s, i) => `${i < (input.step as number) ? "[x]" : "[ ]"} ${s}`).join("  "));
  for (const [l, v] of factRows) lines.push(`${l}: ${toPlain(v)}`);
  if (hasCta) lines.push("", `${toPlain(ctaLabel)}: ${ctaUrl}`);
  if (signoff.trim()) lines.push("", toPlain(signoff));
  lines.push(input.sender.name?.trim() ? `${input.sender.name.trim()}, ${brand.name}` : `The ${brand.name} team`);
  lines.push("", "--", brand.name, ...(brand.mailingAddress?.trim() ? [brand.mailingAddress.trim()] : []), ...(help ? [help] : []), ...brandedFooterLinksText(brand));
  const text = lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();

  return { html, text, unresolved, fillIns: fillInsIn(everything) };
}
