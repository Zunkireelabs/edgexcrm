// Older saved Leads-table layouts name columns that EDGEX-204 renamed for education tenants:
//   "medium"      -> "source_channel"   (Source channel)
//   "form_source" -> "source_account"   (Source page / account)
// "source" and "campaign" keep their key. Applied before the layout is validated, so a person who had Medium or Form Source
// on screen still sees it (under its new name) and nothing they saved is dropped. Pure.

export const EDUCATION_COLUMN_KEY_ALIASES: Readonly<Record<string, string>> = {
  medium: "source_channel",
  form_source: "source_account",
};

/** Renames aliased keys, keeping order, and drops a duplicate if both the old and the new key were saved. */
export function applyColumnKeyAliases(keys: readonly string[], aliases: Readonly<Record<string, string>> | undefined): string[] {
  if (!aliases) return [...keys];
  const out: string[] = [];
  for (const k of keys) {
    const next = Object.prototype.hasOwnProperty.call(aliases, k) ? aliases[k] : k;
    if (!out.includes(next)) out.push(next);
  }
  return out;
}

/** Same rename for a { columnKey: value } map (labels, widths); an explicit entry for the new key wins over the old one. */
export function applyAliasesToKeyedRecord<T>(rec: Record<string, T>, aliases: Readonly<Record<string, string>> | undefined): Record<string, T> {
  if (!aliases) return rec;
  const out: Record<string, T> = {};
  for (const [k, v] of Object.entries(rec)) {
    const next = Object.prototype.hasOwnProperty.call(aliases, k) ? aliases[k] : k;
    if (next !== k && Object.prototype.hasOwnProperty.call(rec, next)) continue;
    out[next] = v;
  }
  return out;
}
