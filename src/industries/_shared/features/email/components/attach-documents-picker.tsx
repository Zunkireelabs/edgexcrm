"use client";

import { useState } from "react";
import { CircleNotchIcon, XIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  MAX_EMAIL_ATTACHMENTS,
  MAX_EMAIL_ATTACHMENT_TOTAL_BYTES,
  MAX_EMAIL_ATTACHMENT_TOTAL_LABEL,
} from "@/lib/email/attachment-limits";

/** What the compose dialog keeps about a chosen file (ids only ever leave the browser, never bytes). */
export interface AttachableDocument {
  id: string;
  name: string;
  document_type: string;
  file_size: number;
}

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

export function attachmentSummary(items: AttachableDocument[]): { label: string; bytes: number; tooMany: boolean; tooBig: boolean } {
  const bytes = items.reduce((n, d) => n + (d.file_size || 0), 0);
  return {
    label: `${items.length} ${items.length === 1 ? "file" : "files"}, ${formatBytes(bytes)}`,
    bytes,
    tooMany: items.length > MAX_EMAIL_ATTACHMENTS,
    tooBig: bytes > MAX_EMAIL_ATTACHMENT_TOTAL_BYTES,
  };
}

interface DocRow {
  id: string;
  name: string;
  original_filename: string;
  document_type: string;
  file_size: number;
  current_version_id?: string | null;
}

/** "Attach" button + a small list of the lead's saved documents (GET /api/v1/leads/:id/documents) with checkboxes. */
export function AttachDocumentsPicker({
  leadId,
  selected,
  onChange,
  disabled = false,
}: {
  leadId: string;
  selected: AttachableDocument[];
  onChange: (next: AttachableDocument[]) => void;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [docs, setDocs] = useState<DocRow[] | null>(null);
  const [failed, setFailed] = useState(false);

  const load = () => {
    setLoading(true);
    setFailed(false);
    fetch(`/api/v1/leads/${leadId}/documents`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("failed"))))
      .then((j) => setDocs(((j?.data?.documents ?? []) as DocRow[]).filter((d) => d.current_version_id !== null)))
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  };
  const togglePanel = () => {
    const next = !open;
    setOpen(next);
    if (next && !docs && !loading) load();
  };

  const selectedIds = new Set(selected.map((d) => d.id));
  const { bytes } = attachmentSummary(selected);

  const toggle = (d: DocRow) => {
    if (selectedIds.has(d.id)) onChange(selected.filter((s) => s.id !== d.id));
    else onChange([...selected, { id: d.id, name: d.original_filename || d.name, document_type: d.document_type, file_size: d.file_size }]);
  };
  /** An unticked file is not selectable once it would break a limit (the reason is shown under the list). */
  const blockReason = (d: DocRow): string | null => {
    if (selectedIds.has(d.id)) return null;
    if (selected.length >= MAX_EMAIL_ATTACHMENTS) return `You can attach up to ${MAX_EMAIL_ATTACHMENTS} files`;
    if (bytes + (d.file_size || 0) > MAX_EMAIL_ATTACHMENT_TOTAL_BYTES) return `Attachments can total at most ${MAX_EMAIL_ATTACHMENT_TOTAL_LABEL}`;
    return null;
  };
  const anyBlocked = (docs ?? []).map(blockReason).find(Boolean) ?? null;

  return (
    <div className="space-y-2">
      <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={togglePanel} aria-expanded={open}>
        <span aria-hidden className="mr-1.5">📎</span>Attach
      </Button>

      {open && (
        <div role="group" aria-label="Attach documents" className="rounded-md border p-2 text-sm">
          {loading && <p className="flex items-center gap-2 text-muted-foreground"><CircleNotchIcon className="h-4 w-4 animate-spin" />Loading documents…</p>}
          {failed && <p className="text-destructive">Could not load the documents.</p>}
          {docs && docs.length === 0 && <p className="text-muted-foreground">No saved documents for this student yet.</p>}
          {docs && docs.length > 0 && (
            <ul className="max-h-48 space-y-1 overflow-y-auto">
              {docs.map((d) => {
                const reason = blockReason(d);
                const label = d.original_filename || d.name;
                return (
                  <li key={d.id}>
                    <label className={`flex items-center gap-2 rounded px-1 py-1 ${reason ? "opacity-50" : "cursor-pointer hover:bg-muted/50"}`}>
                      <input type="checkbox" checked={selectedIds.has(d.id)} disabled={!!reason} onChange={() => toggle(d)} aria-label={label} />
                      <span className="min-w-0 flex-1 truncate">{label}</span>
                      <span className="shrink-0 text-xs text-muted-foreground">{d.document_type.replace(/_/g, " ")} · {formatBytes(d.file_size)}</span>
                    </label>
                  </li>
                );
              })}
            </ul>
          )}
          {anyBlocked && <p role="status" className="mt-2 text-xs text-amber-700">{anyBlocked}</p>}
          <div className="mt-2 flex justify-end">
            <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>Done</Button>
          </div>
        </div>
      )}
    </div>
  );
}

/** The chosen files under the message: a chip each with a remove (x), and the total line. */
export function AttachmentChips({ items, onRemove }: { items: AttachableDocument[]; onRemove: (id: string) => void }) {
  if (items.length === 0) return null;
  const s = attachmentSummary(items);
  return (
    <div className="space-y-1.5" data-testid="attachment-chips">
      <ul className="flex flex-wrap gap-1.5">
        {items.map((d) => (
          <li key={d.id} className="inline-flex max-w-full items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs">
            <span className="truncate">{d.name}</span>
            <span className="text-muted-foreground">{formatBytes(d.file_size)}</span>
            <button type="button" aria-label={`Remove ${d.name}`} onClick={() => onRemove(d.id)} className="rounded p-0.5 hover:bg-background">
              <XIcon className="h-3 w-3" />
            </button>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground" data-testid="attachment-summary">{s.label}</p>
      {(s.tooMany || s.tooBig) && (
        <p role="alert" className="text-xs text-destructive">
          {s.tooMany ? `You can attach up to ${MAX_EMAIL_ATTACHMENTS} files.` : `Attachments can total at most ${MAX_EMAIL_ATTACHMENT_TOTAL_LABEL}.`}
        </p>
      )}
    </div>
  );
}
