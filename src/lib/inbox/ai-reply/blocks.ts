// Shrinks the cards zunkiree-search sends into what the website chat widget draws, and builds the plain-text version that
// Inbox stores. Pure (no network, no database). The input is untrusted JSON from another service: anything that is not
// exactly what the widget draws is dropped, never passed through.

export const MAX_BLOCKS = 5;
const MAX_ITEMS = 5;
const MAX_ROWS = 8;
const MAX_CHIPS = 6;
const MAX_ACTIONS = 4;
const TEXT_MAX = 120;
const LONG_MAX = 300;
const URL_MAX = 500;

export type ZkItem = { name: string; university?: string; city?: string; duration?: string; fee?: string; intakes?: string; ielts?: string; url?: string };
export type ZkAction = { label: string };

export type ZkBlock =
  | { type: "course_results"; title?: string; subtitle?: string; items: ZkItem[]; actions: ZkAction[] }
  | { type: "university_card"; title?: string; subtitle?: string; name: string; city?: string; rows: { label: string; value: string }[]; url?: string; actions: ZkAction[] }
  | { type: "quick_chips"; chips: ZkAction[] };

const KEPT_TYPES = new Set(["course_results", "university_card", "quick_chips"]);

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** A trimmed string cut to `max`, or undefined when it is not text or is empty. Control characters are dropped. */
function str(v: unknown, max = TEXT_MAX): string | undefined {
  if (typeof v !== "string") return undefined;
  const t = v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim();
  return t ? t.slice(0, max) : undefined;
}

/** https links only: no http, javascript:, data: or relative URLs. */
export function safeHttpsUrl(v: unknown): string | undefined {
  const t = str(v, URL_MAX);
  if (!t) return undefined;
  try {
    const u = new URL(t);
    return u.protocol === "https:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}

function actions(v: unknown): ZkAction[] {
  if (!Array.isArray(v)) return [];
  const out: ZkAction[] = [];
  for (const a of v) {
    const label = isObj(a) ? str(a.label, 60) : undefined;
    if (label) out.push({ label });
    if (out.length >= MAX_ACTIONS) break;
  }
  return out;
}

function shrinkOne(raw: unknown): ZkBlock | null {
  if (!isObj(raw) || typeof raw.type !== "string" || !KEPT_TYPES.has(raw.type)) return null;
  const data = isObj(raw.data) ? raw.data : {};
  const title = str(raw.title);
  const subtitle = str(raw.subtitle);

  if (raw.type === "course_results") {
    const items: ZkItem[] = [];
    for (const it of Array.isArray(data.items) ? data.items : []) {
      if (!isObj(it)) continue;
      const name = str(it.name);
      if (!name) continue;
      const item: ZkItem = { name };
      for (const k of ["university", "city", "duration", "fee", "intakes", "ielts"] as const) {
        const v = str(it[k]);
        if (v) item[k] = v;
      }
      const url = safeHttpsUrl(it.url);
      if (url) item.url = url;
      items.push(item);
      if (items.length >= MAX_ITEMS) break;
    }
    if (!items.length) return null;
    return { type: "course_results", ...(title && { title }), ...(subtitle && { subtitle }), items, actions: actions(raw.actions) };
  }

  if (raw.type === "university_card") {
    const name = str(data.name);
    const rows: { label: string; value: string }[] = [];
    for (const r of Array.isArray(data.rows) ? data.rows : []) {
      const label = isObj(r) ? str(r.label, 60) : undefined;
      const value = isObj(r) ? str(r.value, LONG_MAX) : undefined;
      if (label && value) rows.push({ label, value });
      if (rows.length >= MAX_ROWS) break;
    }
    if (!name || !rows.length) return null;
    const city = str(data.city);
    const url = safeHttpsUrl(data.url);
    return { type: "university_card", ...(title && { title }), ...(subtitle && { subtitle }), name, ...(city && { city }), rows, ...(url && { url }), actions: actions(raw.actions) };
  }

  // quick_chips
  const chips: ZkAction[] = [];
  for (const c of Array.isArray(data.chips) ? data.chips : []) {
    const label = isObj(c) ? str(c.label, 60) : undefined;
    if (label) chips.push({ label });
    if (chips.length >= MAX_CHIPS) break;
  }
  return chips.length ? { type: "quick_chips", chips } : null;
}

export interface ShrunkAnswer {
  /** What the widget draws: only the three kept types, shrunk, at most MAX_BLOCKS. Empty = nothing to draw. */
  blocks: ZkBlock[];
  /** What Inbox stores and shows: the answer text plus each kept block's fallback_text (chips-only blocks excluded). */
  text: string;
}

/** Whitelist + shrink the raw `ui_block` blocks, and build the plain-text version. Never throws. */
export function shrinkBlocks(answer: string, rawBlocks: unknown): ShrunkAnswer {
  const blocks: ZkBlock[] = [];
  const lines: string[] = [];
  for (const raw of Array.isArray(rawBlocks) ? rawBlocks : []) {
    if (blocks.length >= MAX_BLOCKS) break;
    const kept = shrinkOne(raw);
    if (!kept) continue;
    blocks.push(kept);
    // Buttons-only blocks (next-step chips) stay out of the stored text: they point at things a text chat cannot do. They still
    // go to the widget as cards. Same rule as zunkiree-search's plain-text channel.
    const fallback = kept.type !== "quick_chips" && isObj(raw) ? str(raw.fallback_text, 1_000) : undefined;
    if (fallback) lines.push(fallback);
  }
  const head = answer.trim();
  return { blocks, text: [head, ...lines].filter(Boolean).join("\n\n") };
}
