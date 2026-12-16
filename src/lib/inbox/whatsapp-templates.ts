// WhatsApp templates. 2a (EDGEX-272): list approved ones from Meta, keep the ones EdgeX can send, check the blanks the
// way Meta does, and turn a pick into the text we store + the payload we send. 2b (EDGEX-273): check a new template
// against Meta's rules and build its create payload.
// Pure except listTemplates (one Graph call, paged). Safe to import on the client for the validators and renderText.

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
  id?: string;
  status?: string;
  rejected_reason?: string;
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

/**
 * A WhatsApp Business Account's templates (up to 5 pages of 100): only APPROVED ones when asked (sending), else every
 * status with its id and rejection reason (managing). Errors in plain words, never the token.
 */
export async function listTemplates(args: {
  wabaId: string;
  token: string;
  status?: "APPROVED";
}): Promise<{ ok: true; templates: RawTemplate[] } | { ok: false; message: string }> {
  const fields = "name,language,category,components,parameter_format" + (args.status ? "" : ",id,status,rejected_reason");
  let url: string | null =
    `${GRAPH_API_BASE}/${encodeURIComponent(args.wabaId)}/message_templates?` +
    (args.status ? `status=${args.status}&` : "") +
    `fields=${fields}&limit=100`;
  const templates: RawTemplate[] = [];
  for (let page = 0; url && page < MAX_PAGES; page++) {
    const res = await graphGet(url, args.token);
    if (!res.ok) return { ok: false, message: res.message };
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
  return { name: t.name, languageCode: t.language, category: t.category, ...(components.length > 0 && { components }) };
}

// ── 2b: new templates ───────────────────────────────────────────────────────────────────────────────────────────────

export interface NewTemplateInput {
  name: string;
  language: string;
  category: string;
  headerText?: string;
  bodyText: string;
  footerText?: string;
  /** One example per blank, which Meta requires to review the template. */
  examples: { header: string[]; body: string[] };
}

/** Blanks a new template's text uses, for the form's example boxes. Null when the numbering is wrong. */
export function blanksIn(text: string | undefined): number | null {
  return positionalCount(text ?? "");
}

/** Meta's rules for a new template, checked before anything is sent (server) and to light up Submit (form). */
export function validateNewTemplate(input: NewTemplateInput): string | null {
  // It also checks what a client POSTs, so wrong types are refused, never thrown on.
  const optStr = (v: unknown) => v === undefined || v === null || typeof v === "string";
  if (!input || typeof input !== "object" || typeof input.bodyText !== "string" || !optStr(input.headerText) || !optStr(input.footerText)) {
    return "Fill in the template.";
  }
  const header = input.headerText?.trim() ?? "";
  const body = input.bodyText?.trim() ?? "";
  const footer = input.footerText?.trim() ?? "";
  if (!/^[a-z0-9_]{1,512}$/.test(input.name ?? "")) return "Name: use lowercase letters, numbers and _ only.";
  if (!/^[a-z]{2,3}(_[A-Z]{2})?$/.test(input.language ?? "")) return "Language: use a code like en or en_US.";
  if (input.category !== "UTILITY" && input.category !== "MARKETING") return "Category: pick Utility or Marketing.";

  const headerBlanks = positionalCount(header);
  if (header.length > 60) return "Header: at most 60 characters.";
  if (headerBlanks === null || headerBlanks > 1) return "Header: at most one blank, written {{1}}.";

  if (!body) return "Body: write the message.";
  if (body.length > 1024) return "Body: at most 1024 characters.";
  const bodyBlanks = positionalCount(body);
  if (bodyBlanks === null) return "Body: number the blanks {{1}}, {{2}}, … with no gaps.";
  if (/^\{\{/.test(body) || /\}\}$/.test(body)) return "Body: can't start or end with a blank.";

  if (footer.length > 60) return "Footer: at most 60 characters.";
  if (/\{\{/.test(footer)) return "Footer: can't have blanks.";

  const ex = input.examples ?? { header: [], body: [] };
  const filled = (vs: unknown, n: number) => {
    const list = vs === undefined ? [] : vs;
    return Array.isArray(list) && list.length === n && list.every((v) => typeof v === "string" && v.trim() !== "");
  };
  if (!filled(ex.header, headerBlanks) || !filled(ex.body, bodyBlanks)) return "Give an example for every blank.";
  return null;
}

/** Meta's create-template body. Call only after validateNewTemplate passed. */
export function buildCreatePayload(input: NewTemplateInput) {
  const header = input.headerText?.trim() ?? "";
  const body = input.bodyText.trim();
  const footer = input.footerText?.trim() ?? "";
  const ex = (vs: string[]) => vs.map((v) => v.trim());
  const examples = { header: input.examples?.header ?? [], body: input.examples?.body ?? [] };
  const components: Record<string, unknown>[] = [];
  if (header) {
    components.push({
      type: "HEADER",
      format: "TEXT",
      text: header,
      ...(examples.header.length > 0 && { example: { header_text: ex(examples.header) } }),
    });
  }
  components.push({
    type: "BODY",
    text: body,
    ...(examples.body.length > 0 && { example: { body_text: [ex(examples.body)] } }),
  });
  if (footer) components.push({ type: "FOOTER", text: footer });
  return { name: input.name, language: input.language, category: input.category, components };
}
