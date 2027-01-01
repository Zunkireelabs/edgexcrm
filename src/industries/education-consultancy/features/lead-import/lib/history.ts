// What an import that was started shows in "Last imports" and on its last step.
export interface PastImport {
  status: string;
  added_count: number;
  rows_deleted_at?: string | null;
}

/** Everything from Start onwards: drafts and unfinished checks are not history. */
export const STARTED_STATUSES = ["queued", "running", "completed", "failed", "undoing", "undone"] as const;

export function resultText({ status, added_count }: PastImport): string {
  const added = `${added_count.toLocaleString("en-US")} added`;
  if (status === "queued" || status === "running") return "Importing…";
  if (status === "undoing") return "Undoing…";
  if (status === "undone") return "Undone";
  return status === "failed" ? `Stopped, ${added}` : added;
}

/** The rows of an import are removed after 30 days, and Undo and the download go with them. */
export const rowsAreGone = (i: PastImport) => !!i.rows_deleted_at;
export const canUndo = (i: PastImport) => (i.status === "completed" || i.status === "failed") && i.added_count > 0 && !rowsAreGone(i);
