// "Introduce a new default column once" (EDGEX-216).
//
// Saved column layouts (Edit columns / the v2 grid) are returned as-is, so anyone who ever customised their
// columns would never see a column added later. For each key listed here, a user whose saved layout lacks it
// gets it inserted ONCE (right after `after` when that column is there, else at the end) and a per
// tenant+user(+scope)+store marker is written. From then on the layout is theirs: hide it and it stays hidden.
//
// A key is only touched when it is valid for the viewer's industry (callers pass their valid keys), so other
// industries are never affected and write nothing.
//
// The marker is also written when there is no saved layout yet (defaults already include the key), so a layout the
// user saves later without the key is never "re-introduced".

export interface IntroducedColumn {
  key: string;
  /** Insert after this column when it is in the layout. */
  after: string;
}

export const INTRODUCED_COLUMNS: readonly IntroducedColumn[] = [{ key: "applications", after: "lead_type" }];

/** The legacy Edit-columns store and the v2 grid store keep separate layouts, so each has its own marker. */
export type ColumnStore = "legacy" | "grid";

function markerKey(store: ColumnStore, tenantId: string, userId: string, scope?: string): string {
  return `leads_columns_introduced_${store}_${tenantId}_${userId}${scope ? `_${scope}` : ""}`;
}

function readMarks(key: string): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === "string") : [];
  } catch {
    return [];
  }
}

export interface IntroduceArgs {
  store: ColumnStore;
  tenantId: string;
  userId: string;
  scope?: string;
  /** The saved layout's column keys (after aliases + unknown-key filter), or null when there is no saved layout. */
  keys: string[] | null;
  /** Keys this viewer may show (their industry's columns). */
  valid: Set<string>;
  /** Called with the new key list when an introduction changed a saved layout, so it is saved too. */
  persist: (keys: string[]) => void;
}

/** Returns the layout with any not-yet-introduced column added (or `keys` unchanged). Never throws. */
export function applyIntroducedColumns(args: IntroduceArgs): string[] | null {
  const { store, tenantId, userId, scope, keys, valid, persist } = args;
  try {
    const mk = markerKey(store, tenantId, userId, scope);
    const marks = readMarks(mk);
    const pending = INTRODUCED_COLUMNS.filter((c) => valid.has(c.key) && !marks.includes(c.key));
    if (pending.length === 0) return keys;
    let next = keys;
    if (keys) {
      next = [...keys];
      for (const c of pending) {
        if (next.includes(c.key)) continue;
        const at = next.indexOf(c.after);
        if (at >= 0) next.splice(at + 1, 0, c.key);
        else next.push(c.key);
      }
    }
    localStorage.setItem(mk, JSON.stringify([...marks, ...pending.map((c) => c.key)]));
    if (next && keys && next.length !== keys.length) persist(next);
    return next;
  } catch {
    return keys;
  }
}
