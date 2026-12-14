// Radix Select can't have an empty-string item value. Where a native <select> used "" for "None" /
// "Unassigned", the caller maps "" to this sentinel at the edge and converts it back before calling the
// existing handler, so what gets stored/saved is unchanged. (EDGEX-236 Phase 2)
export const SELECT_NONE = "__none__";

/** Stored value -> Select value ("" / null / undefined become the sentinel). */
export const toSelectValue = (v: string | null | undefined): string => (v ? v : SELECT_NONE);

/** Select value -> stored value (the sentinel becomes null; use ?? "" at the call site when "" is stored). */
export const fromSelectValue = (v: string): string | null => (v === SELECT_NONE ? null : v);
