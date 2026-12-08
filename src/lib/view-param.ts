// The `?view=board|list` URL convention for pages with a Board | List toggle (/applications, /leads).
// `kanban` is accepted as an alias of `board` so old links and bookmarks (/leads?view=kanban) keep working.

export type ViewParam = "board" | "list";

/** "board" | "kanban" -> "board", "list" -> "list", anything else (or missing) -> null. */
export function parseViewParam(raw: string | null | undefined): ViewParam | null {
  if (raw === "board" || raw === "kanban") return "board";
  if (raw === "list") return "list";
  return null;
}

/** Reads the view from a query string, falling back when it is missing or unknown. */
export function readView(params: URLSearchParams | { get(name: string): string | null }, fallback: ViewParam): ViewParam {
  return parseViewParam(params.get("view")) ?? fallback;
}

/**
 * A copy of the params with `view` set. Every other param (search, filters, sort, list, page...) is kept.
 * `omitWhen`: when the new view equals it, `view` is removed instead (a page whose default view needs no param).
 */
export function writeView(params: URLSearchParams | string, view: ViewParam, omitWhen?: ViewParam): URLSearchParams {
  const next = new URLSearchParams(typeof params === "string" ? params : params.toString());
  if (omitWhen && view === omitWhen) next.delete("view");
  else next.set("view", view);
  return next;
}
