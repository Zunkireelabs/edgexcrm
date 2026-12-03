// Shrinks the cards zunkiree-search sends into what the website chat widget draws, and builds the plain-text version that
// Inbox stores. Pure (no network, no database). The input is untrusted JSON from another service: anything that is not
// exactly what the widget draws is dropped, never passed through.

export const MAX_BLOCKS = 5;
const MAX_ITEMS = 5;
const MAX_ROWS = 8;
const MAX_CHIPS = 6;
const MAX_ACTIONS = 4;
const MAX_LIST = 8; // items / rows / steps / events / checks / parts in the Phase 2a types
const MAX_COLUMNS = 3;
const MAX_TILES = 6;
const TEXT_MAX = 120;
const LONG_MAX = 300;
const URL_MAX = 500;

export type ZkItem = { name: string; university?: string; city?: string; duration?: string; fee?: string; intakes?: string; ielts?: string; url?: string };
export type ZkAction = { label: string };

export type ZkCommon = { title?: string; subtitle?: string; actions: ZkAction[] };
export type ZkTier = "strong" | "good" | "possible" | "needs_review";
export type ZkStatus = "pass" | "partial" | "fail" | "info";

export type ZkBlock =
  | { type: "course_results"; title?: string; subtitle?: string; items: ZkItem[]; actions: ZkAction[] }
  | { type: "university_card"; title?: string; subtitle?: string; name: string; city?: string; rows: { label: string; value: string }[]; url?: string; actions: ZkAction[] }
  | { type: "quick_chips"; chips: ZkAction[] }
  | (ZkCommon & { type: "info_card"; heading: string; rows: { label: string; value: string }[] })
  | (ZkCommon & { type: "comparison_table"; columns: string[]; rows: { label: string; values: string[] }[] })
  | (ZkCommon & { type: "checklist"; items: { label: string; note?: string }[] })
  | (ZkCommon & { type: "timeline"; events: { when: string; title: string; detail?: string }[] })
  | (ZkCommon & { type: "stepper"; steps: { title: string; detail?: string }[] })
  | (ZkCommon & { type: "accordion"; items: { title: string; summary?: string; detail: string }[] })
  | (ZkCommon & { type: "match_cards"; items: { label: string; tier: ZkTier; tierLabel: string; reasons: { text: string; status: ZkStatus }[] }[] })
  | (ZkCommon & { type: "eligibility_meter"; verdict: string; checks: { label: string; ok: boolean; detail: string }[] })
  | (ZkCommon & { type: "cost_calculator"; currency: string; parts: { label: string; value: number }[]; note?: string })
  // Phase 2b: tappable tiles / options (a tap sends the label as the visitor's message), a read-only profile, and a "share your details" signal
  | (ZkCommon & { type: "journey_cards"; tiles: { title: string; description: string }[] })
  | (ZkCommon & { type: "choice_cards"; multi: boolean; options: { label: string; hint?: string }[] })
  | (ZkCommon & { type: "profile_summary"; welcomeBack: boolean; rows: { label: string; value: string }[]; missing: string[] })
  | { type: "lead_form" }
  // A number picked on a slider (the yearly budget): the widget shows it with a Send button that posts "<value> <unit>" as the visitor's message
  | (ZkCommon & { type: "range_slider"; min: number; max: number; step: number; value: number; unit: string });

const KEPT_TYPES = new Set([
  "course_results", "university_card", "quick_chips",
  "info_card", "comparison_table", "checklist", "timeline", "stepper", "accordion", "match_cards", "eligibility_meter", "cost_calculator",
  "journey_cards", "choice_cards", "profile_summary", "lead_form", "range_slider",
]);
const TIERS = new Set<string>(["strong", "good", "possible", "needs_review"]);
const STATUSES = new Set<string>(["pass", "partial", "fail", "info"]);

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

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
/** Up to `max` entries that `pick` accepts. */
function pickAll<T>(v: unknown, max: number, pick: (x: unknown) => T | null): T[] {
  const out: T[] = [];
  for (const x of list(v)) {
    const got = pick(x);
    if (got) out.push(got);
    if (out.length >= max) break;
  }
  return out;
}
const opt = <K extends string>(k: K, v: string | undefined) => (v ? ({ [k]: v } as Record<K, string>) : {});

/** The Phase 2a display-only types. Returns undefined when `type` is not one of them. */
function shrinkMore(type: string, data: Obj, common: ZkCommon): ZkBlock | null | undefined {
  switch (type) {
    case "info_card": {
      const heading = str(data.heading);
      const rows = pickAll(data.rows, MAX_LIST, (r) => {
        const label = isObj(r) ? str(r.label, 60) : undefined;
        const value = isObj(r) ? str(r.value, LONG_MAX) : undefined;
        return label && value ? { label, value } : null;
      });
      return heading && rows.length ? { type, ...common, heading, rows } : null;
    }
    case "comparison_table": {
      const columns = pickAll(data.columns, MAX_COLUMNS + 1, (c) => (isObj(c) ? str(c.label, 60) ?? null : null));
      // a column that is missing, blank or beyond three means the table cannot be trusted: drop it all
      if (columns.length < 2 || columns.length > MAX_COLUMNS || list(data.columns).length !== columns.length) return null;
      const rows = pickAll(data.rows, MAX_LIST, (r) => {
        if (!isObj(r) || !Array.isArray(r.values) || r.values.length !== columns.length) return null;
        const label = str(r.label, 60);
        if (!label) return null;
        // an empty cell stays empty (a dash is drawn); only a non-string cell spoils the row
        if (r.values.some((v) => typeof v !== "string")) return null;
        return { label, values: r.values.map((v) => str(v, LONG_MAX) ?? "") };
      });
      return rows.length ? { type, ...common, columns, rows } : null;
    }
    case "checklist": {
      const items = pickAll(data.items, MAX_LIST, (it) => {
        const label = isObj(it) ? str(it.label) : undefined;
        return label ? { label, ...opt("note", isObj(it) ? str(it.note, LONG_MAX) : undefined) } : null;
      });
      return items.length ? { type, ...common, items } : null;
    }
    case "timeline": {
      const events = pickAll(data.events, MAX_LIST, (e) => {
        const when = isObj(e) ? str(e.when, 60) : undefined;
        const title = isObj(e) ? str(e.title) : undefined;
        return when && title ? { when, title, ...opt("detail", isObj(e) ? str(e.detail, LONG_MAX) : undefined) } : null;
      });
      return events.length ? { type, ...common, events } : null;
    }
    case "stepper": {
      const steps = pickAll(data.steps, MAX_LIST, (st) => {
        const title = isObj(st) ? str(st.title) : undefined;
        return title ? { title, ...opt("detail", isObj(st) ? str(st.detail, LONG_MAX) : undefined) } : null;
      });
      return steps.length ? { type, ...common, steps } : null;
    }
    case "accordion": {
      const items = pickAll(data.items, MAX_LIST, (it) => {
        const title = isObj(it) ? str(it.title) : undefined;
        const detail = isObj(it) ? str(it.detail, 1_000) : undefined;
        return title && detail ? { title, ...opt("summary", isObj(it) ? str(it.summary, LONG_MAX) : undefined), detail } : null;
      });
      return items.length ? { type, ...common, items } : null;
    }
    case "match_cards": {
      const items = pickAll(data.items, MAX_LIST, (it) => {
        if (!isObj(it)) return null;
        const label = str(it.label);
        const tierLabel = str(it.tier_label, 60);
        if (!label || !tierLabel || typeof it.tier !== "string" || !TIERS.has(it.tier)) return null;
        const reasons = pickAll(it.reasons, MAX_LIST, (r) => {
          const text = isObj(r) ? str(r.text, LONG_MAX) : undefined;
          const status = isObj(r) && typeof r.status === "string" && STATUSES.has(r.status) ? (r.status as ZkStatus) : "info";
          return text ? { text, status } : null;
        });
        return { label, tier: it.tier as ZkTier, tierLabel, reasons };
      });
      return items.length ? { type, ...common, items } : null;
    }
    case "eligibility_meter": {
      const verdict = str(data.verdict, LONG_MAX);
      const checks = pickAll(data.checks, MAX_LIST, (c) => {
        const label = isObj(c) ? str(c.label, 60) : undefined;
        if (!label || !isObj(c) || typeof c.ok !== "boolean") return null;
        return { label, ok: c.ok, detail: str(c.detail, LONG_MAX) ?? "" };
      });
      return verdict && checks.length ? { type, ...common, verdict, checks } : null;
    }
    case "cost_calculator": {
      const currency = str(data.currency, 8);
      const parts = pickAll(data.parts, MAX_LIST, (p) => {
        const label = isObj(p) ? str(p.label, 60) : undefined;
        const value = isObj(p) ? p.value : undefined;
        return label && typeof value === "number" && Number.isFinite(value) && Math.abs(value) < 1e12 ? { label, value } : null;
      });
      return currency && parts.length ? { type, ...common, currency, parts, ...opt("note", str(data.note, LONG_MAX)) } : null;
    }
    case "journey_cards": {
      // the search service needs at least two tiles; a single leftover tile is not a choice
      const tiles = pickAll(data.tiles, MAX_TILES, (t) => {
        const title = isObj(t) ? str(t.title, 60) : undefined;
        const description = isObj(t) ? str(t.description, 160) : undefined;
        return title && description ? { title, description } : null;
      });
      return tiles.length >= 2 ? { type, ...common, tiles } : null;
    }
    case "choice_cards": {
      const options = pickAll(data.options, MAX_LIST, (o) => {
        const label = isObj(o) ? str(o.label, 60) : undefined;
        return label ? { label, ...opt("hint", isObj(o) ? str(o.hint, 120) : undefined) } : null;
      });
      // multi-select is shown as single choice for now: a tap sends one label
      return options.length ? { type, ...common, multi: data.multi === true, options } : null;
    }
    case "profile_summary": {
      const rows = pickAll(data.rows, MAX_LIST, (r) => {
        const label = isObj(r) ? str(r.label, 60) : undefined;
        const value = isObj(r) ? str(r.value, LONG_MAX) : undefined;
        return label && value ? { label, value } : null;
      });
      const missing = pickAll(data.missing, MAX_CHIPS, (m) => str(m, 60) ?? null);
      return rows.length ? { type, ...common, welcomeBack: data.welcome_back === true, rows, missing } : null;
    }
    case "range_slider": {
      const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && Math.abs(v) < 1e12 ? v : undefined);
      const min = num(data.min);
      const max = num(data.max);
      const step = num(data.step);
      const unit = str(data.unit, 8);
      if (min === undefined || max === undefined || step === undefined || !unit || !(min < max) || !(step > 0) || (max - min) / step > 100_000) return null;
      // the starting value is kept inside the range; a missing one starts in the middle
      const raw = num(data.value) ?? (min + max) / 2;
      return { type, ...common, min, max, step, value: Math.min(max, Math.max(min, raw)), unit };
    }
    case "lead_form":
      // Nothing from the form's fields is passed on: the widget opens its own details card.
      return { type: "lead_form" };
    default:
      return undefined;
  }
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

  if (raw.type !== "quick_chips") return shrinkMore(raw.type, data, { ...(title && { title }), ...(subtitle && { subtitle }), actions: actions(raw.actions) }) ?? null;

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
