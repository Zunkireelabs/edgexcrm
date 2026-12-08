"use client";

// EDGEX-216 item 4 B: the note saved ON the application (application.notes, edited in the Edit dialog) is shown pinned
// as "Earlier note" at the top of the Notes tab and in the Overview's Notes section, so all notes live in one place.

export function EarlierNote({ text, onEdit }: { text: string; onEdit?: () => void }) {
  return (
    <div className="rounded-[12px] bg-[#fafafa] p-3 shadow-[inset_0_0_0_1px_#eeeff1]" data-testid="earlier-note">
      <div className="flex items-center gap-2">
        <span className="rounded-[6px] bg-[#f1f1f2] px-1.5 py-0.5 text-[11px] font-semibold leading-4 text-[#2b2d2f]">Earlier note</span>
        <span className="text-[12px] text-black/50">saved on the application</span>
        {onEdit && (
          <button type="button" onClick={onEdit} className="ml-auto rounded-[4px] text-[13px] text-[#266df0] outline-none hover:underline focus-visible:ring-2 focus-visible:ring-[#266df0]/50">
            Edit
          </button>
        )}
      </div>
      <p className="m-0 mt-2 whitespace-pre-wrap break-words text-[14px] leading-5 text-[#2b2d2f]">{text}</p>
    </div>
  );
}

/** application.notes with only blanks counts as no note. */
export function earlierNoteText(notes: string | null | undefined): string | null {
  return notes && notes.trim() ? notes : null;
}
