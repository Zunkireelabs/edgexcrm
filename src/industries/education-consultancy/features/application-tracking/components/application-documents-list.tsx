"use client";

import { FileTextIcon } from "@/components/icons";
import { EmptyState } from "../../lead-detail/ui";
import { DocumentChip, type NoteDocument } from "./note-attachment-ui";
import { formatDate } from "@/lib/date";

export interface ApplicationDocument extends NoteDocument {
  created_at: string;
}

/** Every file attached to THIS application — the same files that show on their notes, all in one place. */
export function ApplicationDocumentsList({
  docs,
  loading,
  currentUserId,
  isAdmin,
  canManage,
  onChanged,
}: {
  docs: ApplicationDocument[];
  loading: boolean;
  currentUserId: string;
  isAdmin: boolean;
  canManage: boolean;
  onChanged: () => void;
}) {
  if (loading) return <p className="m-0 py-4 text-center text-[13px] text-black/50">Loading…</p>;
  if (docs.length === 0) {
    return (
      <EmptyState
        icon={<FileTextIcon />} title="No documents yet"
        line={canManage ? "Attach files to a note: offer, conditional or unconditional letters show up here." : "Files attached to this application show up here."}
      />
    );
  }
  return (
    <ul className="m-0 list-none space-y-2 p-0" aria-label="Application documents">
      {docs.map((doc) => (
        <li key={doc.id} className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] p-3 shadow-[inset_0_0_0_1px_#eeeff1]">
          <DocumentChip
            doc={doc}
            canRename={canManage}
            canDelete={isAdmin || doc.uploaded_by === currentUserId}
            onChanged={onChanged}
          />
          <span className="text-[12px] text-black/50">{formatDate(doc.created_at)}</span>
        </li>
      ))}
    </ul>
  );
}
