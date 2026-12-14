// WhatsApp approved templates (EDGEX-272, Phase 2a): list them from Meta, keep the ones EdgeX can send, check the
// blanks the way Meta does, and turn a pick into the text we store + the payload we send.
// Pure except listApprovedTemplates (one Graph call, paged). Safe to import on the client for validateParams/renderText.

import type { TemplateContent, TemplateComponent } from "./adapters/types";
import { GRAPH_API_BASE } from "./graph-api";
import { graphGet } from "./whatsapp-health";

export interface Template {
  name: string;
  language: string;
  category: string;
  headerText: string | null;
  headerParams: number;
  bodyText: string;
  bodyParams: number;
  footerText: string | null;
  examples: { header: string[]; body: string[] };
}

export interface TemplateParams {
  header: string[];
  body: string[];
}

/** Meta's raw template, only the fields we read. */
export interface RawTemplate {
  name?: string;
  language?: string;
  category?: string;
  parameter_format?: string;
  components?: Array<{
    type?: string;
    format?: string;
    text?: string;
    example?: { header_text?: string[]; body_text?: string[][] };
    buttons?: Array<{ type?: string; url?: string }>;
  }>;
}

const MAX_PAGES = 5;
const GRAPH_HOST = "https://graph.facebook.com/"; // also covers GRAPH_API_BASE, whatever version Meta's link names

/** All APPROVED templates of a WhatsApp Business Account (up to 5 pages of 100). Errors in plain words, never the token. */
export async function listApprovedTemplates(args: {
  wabaId: string;
  token: string;
}): Promise<{ ok: true; templates: RawTemplate[] } | { ok: false; message: string }> {
  let url: string | null =
    `${GRAPH_API_BASE}/${encodeURIComponent(args.wabaId)}/message_templates` +
    "?status=APPROVED&fields=name,language,category,components,parameter_format&limit=100";
  const templates: RawTemplate[] = [];
  for (let page = 0; url && page < MAX_PAGES; page++) {
    const res = await graphGet(url, args.token);
    if (!res.ok) return { ok: false, message: res.message.split(args.token).join("…") };
    const body = (res.data ?? {}) as { data?: unknown; paging?: { next?: unknown } };
    if (Array.isArray(body.data)) templates.push(...(body.data as RawTemplate[]));
    // Our token rides in the header: follow a next link only on Meta's own host, else stop with what we have.
    const next = body.paging?.next;
    url = typeof next === "string" && next.startsWith(GRAPH_HOST) ? next : null;
  }
  return { ok: true, templates };
}

/** Number of blanks in `text` when they are exactly {{1}}..{{n}}; null for anything else (named, gaps). */
function positionalCount(text: string): number | null {
  const all = [...text.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)].map((m) => m[1]);
  if (all.some((v) => !/^\d+$/.test(v))) return null;
  const nums = new Set(all.map(Number));
  for (let i = 1; i <= nums.size; i++) if (!nums.has(i)) return null;
  return nums.size;
}

const SIMPLE_BUTTONS = new Set(["QUICK_REPLY", "PHONE_NUMBER", "URL"]);

/** One raw template → a Template EdgeX can send, or null when it uses something we don't support yet. */
function toTemplate(raw: RawTemplate): Template | null {
  if (!raw.name || !raw.language) return null;
  if (raw.parameter_format && raw.parameter_format !== "POSITIONAL") return null;
  const t: Template = {
    name: raw.name,
    language: raw.language,
    category: raw.category ?? "",
    headerText: null,
    headerParams: 0,
    bodyText: "",
    bodyParams: 0,
    footerText: null,
    examples: { header: [], body: [] },
  };
  let hasBody = false;
  for (const c of raw.components ?? []) {
    const type = (c.type ?? "").toUpperCase();
    if (type === "HEADER") {
      if ((c.format ?? "").toUpperCase() !== "TEXT" || typeof c.text !== "string") return null;
      const n = positionalCount(c.text);
      if (n === null || n > 1) return null;
      t.headerText = c.text;
      t.headerParams = n;
      t.examples.header = c.example?.header_text ?? [];
    } else if (type === "BODY") {
      if (typeof c.text !== "string") return null;
      const n = positionalCount(c.text);
      if (n === null) return null;
      hasBody = true;
      t.bodyText = c.text;
      t.bodyParams = n;
      t.examples.body = c.example?.body_text?.[0] ?? [];
    } else if (type === "FOOTER") {
      t.footerText = typeof c.text === "string" ? c.text : null;
    } else if (type === "BUTTONS") {
      for (const b of c.buttons ?? []) {
        const bt = (b.type ?? "").toUpperCase();
        if (!SIMPLE_BUTTONS.has(bt)) return null; // copy-code, OTP, flow, catalog…
        if (bt === "URL" && /\{\{/.test(b.url ?? "")) return null;
      }
    } else {
      return null; // carousel, limited-time offer, anything new
    }
  }
  return hasBody ? t : null;
}

export function toSupported(raw: RawTemplate[]): { supported: Template[]; unsupportedCount: number } {
  const supported: Template[] = [];
  let unsupportedCount = 0;
  for (const r of raw) {
    const t = toTemplate(r);
    if (t) supported.push(t);
    else unsupportedCount++;
  }
  return { supported, unsupportedCount };
}

/** Meta's rules for a blank (error 132018): filled, ≤ 1000 chars, no newline, no tab, no 4+ spaces in a row. */
export function validateParams(t: Template, params: TemplateParams): string | null {
  if (params.header.length !== t.headerParams || params.body.length !== t.bodyParams) {
    return "Fill in every blank of this template.";
  }
  for (const raw of [...params.header, ...params.body]) {
    const v = typeof raw === "string" ? raw.trim() : "";
    if (!v) return "Fill in every blank of this template.";
    if (v.length > 1000) return "A blank can be at most 1000 characters.";
    if (/[\n\r]/.test(v)) return "A blank can't contain a new line.";
    if (/\t/.test(v)) return "A blank can't contain a tab.";
    if (/ {4,}/.test(v)) return "A blank can't contain 4 or more spaces in a row.";
  }
  return null;
}

const fill = (text: string, values: string[]) =>
  text.replace(/\{\{\s*(\d+)\s*\}\}/g, (m, n: string) => values[Number(n) - 1]?.trim() || m) // an empty blank stays {{n}} in the preview;

/** The words the student receives: header, body and footer, blanks filled. Stored as content_text. */
export function renderText(t: Template, params: TemplateParams): string {
  return [t.headerText && fill(t.headerText, params.header), fill(t.bodyText, params.body), t.footerText]
    .filter((s): s is string => !!s)
    .join("\n");
}

export function buildTemplateContent(t: Template, params: TemplateParams): TemplateContent {
  const components: TemplateComponent[] = [];
  const asParams = (vs: string[]) => vs.map((v) => ({ type: "text" as const, text: v.trim() }));
  if (t.headerParams > 0) components.push({ type: "header", parameters: asParams(params.header) });
  if (t.bodyParams > 0) components.push({ type: "body", parameters: asParams(params.body) });
  return { name: t.name, languageCode: t.language, ...(components.length > 0 && { components }) };
}
