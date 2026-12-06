"use client";

import { useRef, useState } from "react";
import { CircleNotchIcon, XIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  DEVICE_FILE_ACCEPT,
  MAX_EMAIL_ATTACHMENTS,
  MAX_EMAIL_ATTACHMENT_TOTAL_BYTES,
  MAX_EMAIL_ATTACHMENT_TOTAL_LABEL,
  deviceFileProblem,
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

/** Count and size over everything chosen (EdgeX documents and computer files together). */
export function attachmentSummary<T extends { file_size: number }>(items: T[]): { label: string; bytes: number; tooMany: boolean; tooBig: boolean } {
  const bytes = items.reduce((n, d) => n + (d.file_size || 0), 0);
  return {
    label: `${items.length} ${items.length === 1 ? "file" : "files"} · ${formatBytes(bytes)} of ${MAX_EMAIL_ATTACHMENT_TOTAL_LABEL}`,
    bytes,
    tooMany: items.length > MAX_EMAIL_ATTACHMENTS,
    tooBig: bytes > MAX_EMAIL_ATTACHMENT_TOTAL_BYTES,
  };
}

/** A file picked from the computer, as the summary and chips see it. */
const asSized = (files: File[]) => files.map((f) => ({ file_size: f.size }));
export const deviceFileKey = (f: File) => `${f.name}:${f.size}:${f.lastModified}`;

interface DocRow {
  id: string;
  name: string;
  original_filename: string;
  document_type: string;
  file_size: number;
  current_version_id?: string | null;
}

/**
 * "Attach" button. It offers two sources, mixable in one email: "From EdgeX" (the lead's saved documents, only when there is a lead)
 * and "From computer" (any allowed file; it goes only with this email and is NOT saved in EdgeX).
 * Documents travel as ids; computer files travel as the files themselves in the send request.
 */
export function AttachDocumentsPicker({
  leadId,
  selected,
  onChange,
  deviceFiles = [],
  onDeviceFilesChange,
  disabled = false,
}: {
  leadId?: string;
  selected: AttachableDocument[];
  onChange: (next: AttachableDocument[]) => void;
  deviceFiles?: File[];
  onDeviceFilesChange?: (next: File[]) => void;
  disabled?: boolean;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [docs, setDocs] = useState<DocRow[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);

  const load = () => {
    if (!leadId) return;
    setLoading(true);
    setFailed(false);
    fetch(`/api/v1/leads/${leadId}/documents`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("failed"))))
      .then((j) => setDocs(((j?.data?.documents ?? []) as DocRow[]).filter((d) => d.current_version_id !== null)))
      .catch(() => setFailed(true))
      .finally(() => setLoading(false));
  };
  const openEdgexPanel = () => {
    const next = !open;
    setOpen(next);
    if (next && !docs && !loading) load();
  };

  const selectedIds = new Set(selected.map((d) => d.id));
  const docsBytes = attachmentSummary(selected).bytes;
  const deviceBytes = deviceFiles.reduce((n, f) => n + f.size, 0);
  const totalCount = selected.length + deviceFiles.length;
  const totalBytes = docsBytes + deviceBytes;

  const toggle = (d: DocRow) => {
    if (selectedIds.has(d.id)) onChange(selected.filter((s) => s.id !== d.id));
    else onChange([...selected, { id: d.id, name: d.original_filename || d.name, document_type: d.document_type, file_size: d.file_size }]);
  };
  /** An unticked file is not selectable once it would break a limit (the reason is shown under the list). */
  const blockReason = (d: DocRow): string | null => {
    if (selectedIds.has(d.id)) return null;
    if (totalCount >= MAX_EMAIL_ATTACHMENTS) return `You can attach up to ${MAX_EMAIL_ATTACHMENTS} files`;
    if (totalBytes + (d.file_size || 0) > MAX_EMAIL_ATTACHMENT_TOTAL_BYTES) return `Attachments can total at most ${MAX_EMAIL_ATTACHMENT_TOTAL_LABEL}`;
    return null;
  };
  const anyBlocked = (docs ?? []).map(blockReason).find(Boolean) ?? null;

  /** Instant feedback in the browser; the server checks everything again and is the real gate. */
  const addDeviceFiles = (picked: File[]) => {
    const found: string[] = [];
    const next = [...deviceFiles];
    const have = new Set(next.map(deviceFileKey));
    let count = totalCount;
    let bytes = totalBytes;
    for (const f of picked) {
      if (have.has(deviceFileKey(f))) continue;
      const problem = deviceFileProblem(f) ?? (f.size === 0 ? `"${f.name}" is empty, so it can't be attached.` : null);
      if (problem) { found.push(problem); continue; }
      if (count >= MAX_EMAIL_ATTACHMENTS) { found.push(`You can attach up to ${MAX_EMAIL_ATTACHMENTS} files.`); continue; }
      if (bytes + f.size > MAX_EMAIL_ATTACHMENT_TOTAL_BYTES) { found.push(`"${f.name}" would take the attachments over ${MAX_EMAIL_ATTACHMENT_TOTAL_LABEL}.`); continue; }
      next.push(f);
      have.add(deviceFileKey(f));
      count += 1;
      bytes += f.size;
    }
    setProblems([...new Set(found)]);
    if (next.length !== deviceFiles.length) onDeviceFilesChange?.(next);
  };

  return (
    <div className="space-y-2">
      <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => setMenuOpen((v) => !v)} aria-expanded={menuOpen}>
        <span aria-hidden className="mr-1.5">📎</span>Attach
      </Button>

      {menuOpen && (
        <div role="menu" aria-label="Attach from" className="flex flex-wrap gap-2">
          {leadId && (
            <Button type="button" variant="secondary" size="sm" role="menuitem" onClick={openEdgexPanel} aria-expanded={open}>From EdgeX</Button>
          )}
          {onDeviceFilesChange && (
            <Button type="button" variant="secondary" size="sm" role="menuitem" onClick={() => fileInput.current?.click()}>From computer</Button>
          )}
        </div>
      )}
      {onDeviceFilesChange && (
        <input
          ref={fileInput}
          type="file"
          multiple
          accept={DEVICE_FILE_ACCEPT}
          className="hidden"
          data-testid="device-file-input"
          aria-label="Attach files from your computer"
          onChange={(e) => {
            addDeviceFiles(Array.from(e.target.files ?? []));
            e.target.value = ""; // the same file can be picked again after it was removed
          }}
        />
      )}
      {problems.length > 0 && (
        <div role="alert" className="space-y-0.5 text-xs text-destructive" data-testid="device-file-problems">
          {problems.map((p) => <p key={p}>{p}</p>)}
        </div>
      )}

      {leadId && open && (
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

/** The chosen files under the message: a chip each with a remove (x), the count/size line, and the reason when over a limit. */
export function AttachmentChips({
  items,
  deviceFiles = [],
  onRemove,
  onRemoveDevice,
}: {
  items: AttachableDocument[];
  deviceFiles?: File[];
  onRemove: (id: string) => void;
  onRemoveDevice?: (key: string) => void;
}) {
  if (items.length === 0 && deviceFiles.length === 0) return null;
  const s = attachmentSummary([...items.map((d) => ({ file_size: d.file_size })), ...asSized(deviceFiles)]);
  return (
    <div className="space-y-1.5" data-testid="attachment-chips">
      <ul className="flex flex-wrap gap-1.5">
        {items.map((d) => (
          <li key={d.id} title="From EdgeX" className="inline-flex max-w-full items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs">
            <span className="truncate">{d.name}</span>
            <span className="text-muted-foreground">{formatBytes(d.file_size)}</span>
            <button type="button" aria-label={`Remove ${d.name}`} onClick={() => onRemove(d.id)} className="rounded p-0.5 hover:bg-background">
              <XIcon className="h-3 w-3" />
            </button>
          </li>
        ))}
        {deviceFiles.map((f) => (
          <li key={deviceFileKey(f)} title="From your computer (not saved in EdgeX)" data-source="computer" className="inline-flex max-w-full items-center gap-1 rounded-md bg-muted px-2 py-1 text-xs">
            <span className="truncate">{f.name}</span>
            <span className="text-muted-foreground">{formatBytes(f.size)}</span>
            <button type="button" aria-label={`Remove ${f.name}`} onClick={() => onRemoveDevice?.(deviceFileKey(f))} className="rounded p-0.5 hover:bg-background">
              <XIcon className="h-3 w-3" />
            </button>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground" data-testid="attachment-summary">{s.label}</p>
      {(s.tooMany || s.tooBig) && (
        <p role="alert" className="text-xs text-destructive">
          {s.tooMany ? `You can attach up to ${MAX_EMAIL_ATTACHMENTS} files. Remove some to send.` : `Attachments can total at most ${MAX_EMAIL_ATTACHMENT_TOTAL_LABEL}. Remove some to send.`}
        </p>
      )}
    </div>
  );
}
