// The page's calls to /api/v1/lead-imports. Every failure becomes a sentence that can be shown as it is.
export interface ImportSummary {
  id: string;
  kind: "lead" | "contact";
  file_name: string;
  status: "draft" | "checking" | "ready" | "queued" | "running" | "completed" | "failed" | "undoing" | "undone";
  total_count: number;
  new_count: number;
  have_count: number;
  maybe_count: number;
  twice_count: number;
  bad_count: number;
  added_count: number;
  skipped_count: number;
  failed_count: number;
  undone_count: number;
  kept_count: number;
  error: string | null;
  rows_deleted_at: string | null;
}

export type ImportListItem = Pick<ImportSummary, "id" | "file_name" | "status" | "added_count" | "rows_deleted_at"> & { created_at: string };

export interface CheckedImportRow {
  id: string;
  row_number: number;
  mapped: Record<string, string>;
  problem: string | null;
  twice_of_row: number | null;
  person: { id: string; name: string; assigned_to: string | null; contact: boolean; stage: string | null } | null;
}

export async function call<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api/v1/lead-imports${path}`, body === undefined ? undefined : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const json = await response.json().catch(() => null);
  if (!response.ok) {
    const details = json?.error?.details as Record<string, string[]> | undefined;
    throw new Error(Object.values(details ?? {})[0]?.[0] ?? json?.error?.message ?? "Something went wrong. Try again.");
  }
  return (json.meta ? json : json.data) as T;
}
