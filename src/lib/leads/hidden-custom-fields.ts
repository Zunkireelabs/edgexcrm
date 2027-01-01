// custom_fields keys that are bookkeeping, not answers: kept on the lead, never listed to staff or sent to the AI.
export const HIDDEN_CUSTOM_KEYS: ReadonlySet<string> = new Set(["import_batch"]);

export function shownCustomFields<T>(custom: Record<string, T> | null | undefined): Record<string, T> {
  return Object.fromEntries(Object.entries(custom ?? {}).filter(([key]) => !HIDDEN_CUSTOM_KEYS.has(key)));
}
