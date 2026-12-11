import { navState } from "../../record-preview/lib/nav";

/**
 * Prev/next context for the application detail page (EDGEX-183). Modelled on lead-detail/lib/lead-nav.ts but with its own
 * sessionStorage key. The Applications list writes it for every page it shows; the board writes it when a card is opened
 * (its loaded cards, column by column). The detail page reads it for J/K, the arrows and "N of T in Uni applications".
 * Every storage access is wrapped: blocked storage or a bad value just means "no context" (arrows hidden).
 */
export const APPLICATION_NAV_KEY = "edgex.applicationNav";
/** The board never stores more than this many ids (a loaded board can hold thousands of cards). */
export const MAX_BOARD_NAV_IDS = 500;
const BOARD_PATH = "/applications";

export interface ApplicationNavContext {
  /** "list": ids are one server page, neighbours across a page edge are fetched. "board": the loaded cards, no paging. */
  kind: "list" | "board";
  viewLabel: string;
  /** Where "back" goes: the board/list URL with its filters (a same-origin /applications path). */
  href: string;
  /** boardStateQuery of the view (f, q, sort, tab, pipeline), without offset/limit: reproduces the list for paging. */
  query: string;
  page: number;
  pageSize: number;
  /** Ids on the current page (list) or the loaded cards in board order (board). */
  ids: string[];
  total: number;
}

export function isApplicationNavContext(v: unknown): v is ApplicationNavContext {
  if (!v || typeof v !== "object") return false;
  const c = v as Record<string, unknown>;
  return (
    (c.kind === "list" || c.kind === "board") &&
    typeof c.viewLabel === "string" &&
    typeof c.href === "string" && c.href.startsWith(BOARD_PATH) &&
    typeof c.query === "string" &&
    Number.isInteger(c.page) && (c.page as number) >= 1 &&
    Number.isInteger(c.pageSize) && (c.pageSize as number) >= 1 &&
    Array.isArray(c.ids) && (c.ids as unknown[]).every((i) => typeof i === "string") &&
    Number.isInteger(c.total) && (c.total as number) >= 0
  );
}

export function writeApplicationNav(ctx: ApplicationNavContext, storage?: Pick<Storage, "setItem">): void {
  try {
    (storage ?? sessionStorage).setItem(APPLICATION_NAV_KEY, JSON.stringify(ctx));
  } catch {
    /* storage unavailable: the detail page shows no arrows */
  }
}

export function readApplicationNav(storage?: Pick<Storage, "getItem">): ApplicationNavContext | null {
  try {
    const raw = (storage ?? sessionStorage).getItem(APPLICATION_NAV_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isApplicationNavContext(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** The "back" path an applicationDetailHref(...) carries (the board URL with its state), or the plain board. */
export function backPathOf(detailHref: string): string {
  try {
    const back = new URL(detailHref, "http://x").searchParams.get("back");
    return back && back.startsWith(BOARD_PATH) ? back : BOARD_PATH;
  } catch {
    return BOARD_PATH;
  }
}

/** The list context for one shown page. */
export function listNavContext(input: {
  href: string;
  query: string;
  offset: number;
  limit: number;
  ids: string[];
  total: number;
}): ApplicationNavContext {
  const pageSize = Math.max(1, input.limit);
  const page = Math.floor(input.offset / pageSize) + 1;
  return { kind: "list", viewLabel: "Uni applications", href: withPageParam(input.href, page), query: input.query, page, pageSize, ids: input.ids, total: input.total };
}

/** The board context: loaded cards flattened column by column (stage order, then each column's own order). */
export function boardNavContext(input: {
  href: string;
  query: string;
  stageIds: string[];
  cardsByStage: Record<string, { id: string }[] | undefined>;
}): ApplicationNavContext {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const sid of input.stageIds) {
    for (const c of input.cardsByStage[sid] ?? []) {
      if (seen.has(c.id)) continue;
      seen.add(c.id);
      ids.push(c.id);
    }
  }
  const capped = ids.slice(0, MAX_BOARD_NAV_IDS);
  return { kind: "board", viewLabel: "Uni applications", href: input.href, query: input.query, page: 1, pageSize: Math.max(1, capped.length), ids: capped, total: capped.length };
}

/** The board URL with ?page= set (dropped on page 1, like the list's own URL). */
export function withPageParam(href: string, page: number): string {
  const [path, qs = ""] = href.split("?");
  const p = new URLSearchParams(qs);
  if (!p.has("view")) return href; // the board has no pages
  if (page <= 1) p.delete("page");
  else p.set("page", String(page));
  const s = p.toString();
  return s ? `${path}?${s}` : path;
}

export interface ResolvedApplicationNav {
  position: number;
  total: number;
  viewLabel: string;
  backHref: string;
  hasPrev: boolean;
  hasNext: boolean;
  /** Id on the current page, or null when the neighbour lives on the adjacent page (fetch it). */
  prevId: string | null;
  nextId: string | null;
}

/** Applies only when this application is in the context (a direct link or another tab leaves a stale one behind). */
export function resolveApplicationNav(ctx: ApplicationNavContext | null, applicationId: string): ResolvedApplicationNav | null {
  if (!ctx) return null;
  const rowIndex = ctx.ids.indexOf(applicationId);
  if (rowIndex < 0) return null;
  const st = navState({ rowIndex, rowCount: ctx.ids.length, page: ctx.page, pageSize: ctx.pageSize, total: ctx.total });
  return {
    position: st.position,
    total: st.total,
    viewLabel: ctx.viewLabel,
    backHref: ctx.href,
    hasPrev: st.hasPrev,
    hasNext: st.hasNext,
    prevId: st.prev?.kind === "row" ? ctx.ids[st.prev.index] : null,
    nextId: st.next?.kind === "row" ? ctx.ids[st.next.index] : null,
  };
}

/** The "?…" part of a context href, i.e. the board query applicationDetailHref() expects. */
export function boardQueryOf(href: string): string {
  const i = href.indexOf("?");
  return i < 0 ? "" : href.slice(i + 1);
}

/** The id J/K lands on across a list page edge: fetches the neighbouring page with the view's own query. */
export async function fetchAdjacentApplicationId(
  ctx: ApplicationNavContext,
  dir: "next" | "prev",
  fetcher: typeof fetch = fetch,
): Promise<{ id: string; ctx: ApplicationNavContext } | null> {
  if (ctx.kind !== "list") return null;
  const page = dir === "next" ? ctx.page + 1 : ctx.page - 1;
  if (page < 1) return null;
  const params = new URLSearchParams(ctx.query);
  params.set("offset", String((page - 1) * ctx.pageSize));
  params.set("limit", String(ctx.pageSize));
  try {
    const res = await fetcher(`/api/v1/applications/board-page?${params.toString()}`);
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: { cards?: Array<{ id: string }>; total?: number } };
    const ids = (body.data?.cards ?? []).map((a) => a.id);
    if (ids.length === 0) return null;
    return {
      id: dir === "next" ? ids[0] : ids[ids.length - 1],
      ctx: { ...ctx, page, ids, href: withPageParam(ctx.href, page), total: body.data?.total ?? ctx.total },
    };
  } catch {
    return null;
  }
}
