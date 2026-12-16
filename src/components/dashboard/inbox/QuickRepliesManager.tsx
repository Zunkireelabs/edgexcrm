"use client";

// EDGEX-287: owner/admin list, add, edit and delete for quick replies. A failed save keeps what was typed.

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { PencilSimpleIcon, PlusIcon, TrashIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useChangeSnapshot, useDiscardGuard } from "@/components/ui/discard-guard";
import { QUICK_REPLY_BODY_MAX, QUICK_REPLY_TITLE_MAX } from "@/lib/inbox/quick-reply-validation";

export interface QuickReply {
  id: string;
  title: string;
  body: string;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  list: QuickReply[] | null;
  /** The list could not be loaded (known by the picker that fetches it). */
  failed: boolean;
  onChange: (list: QuickReply[]) => void;
  reload: () => Promise<void>;
}

const sortByTitle = (l: QuickReply[]) => [...l].sort((a, b) => a.title.localeCompare(b.title));

export function QuickRepliesManager({ open, onOpenChange, list, failed, onChange, reload }: Props) {
  // editing: null = just the list; "new" = add form; else the id being edited
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<QuickReply | null>(null);

  // Esc, × and Cancel ask before throwing away a changed form (EDGEX-224's shared question).
  const { isDirty } = useChangeSnapshot(editing ? { title, body } : null, `${open}:${editing}`);
  const guard = useDiscardGuard({ isDirty, onClose: () => onOpenChange(false) });

  useEffect(() => {
    if (open) {
      setEditing(null);
      if (list === null) void reload();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run when the dialog opens only
  }, [open]);

  const startEdit = (q: QuickReply | null) => {
    setEditing(q ? q.id : "new");
    setTitle(q?.title ?? "");
    setBody(q?.body ?? "");
  };

  const save = async () => {
    if (saving || !title.trim() || !body.trim()) return;
    setSaving(true);
    try {
      const isNew = editing === "new";
      const res = await fetch(isNew ? "/api/v1/inbox/quick-replies" : `/api/v1/inbox/quick-replies/${editing}`, {
        method: isNew ? "POST" : "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, body }),
      });
      if (!res.ok) throw new Error(String(res.status));
      const saved = ((await res.json()) as { data: QuickReply }).data;
      const rest = (list ?? []).filter((q) => q.id !== saved.id);
      onChange(sortByTitle([...rest, saved]));
      setEditing(null);
    } catch {
      toast.error("Couldn't save the quick reply. Your text is still here."); // the typed text stays in the form
    } finally {
      setSaving(false);
    }
  };

  // Throws on failure so the confirm box stays open (it closes only when this resolves).
  const remove = async () => {
    if (!deleting) return;
    let res: Response;
    try {
      res = await fetch(`/api/v1/inbox/quick-replies/${deleting.id}`, { method: "DELETE" });
    } catch {
      toast.error("Couldn't delete the quick reply.");
      throw new Error("network");
    }
    if (!res.ok && res.status !== 404) {
      toast.error("Couldn't delete the quick reply.");
      throw new Error(String(res.status));
    }
    onChange((list ?? []).filter((q) => q.id !== deleting.id));
    setDeleting(null);
  };

  return (
    <>
      <Dialog open={open} onOpenChange={guard.onOpenChange}>
        <DialogContent className="sm:max-w-[480px]">
          <DialogHeader>
            <DialogTitle>Quick replies</DialogTitle>
            <DialogDescription>Saved answers everyone on the team can insert into a message. They are never sent by themselves.</DialogDescription>
          </DialogHeader>

          {editing ? (
            <div className="flex flex-col gap-3">
              <Input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={QUICK_REPLY_TITLE_MAX} placeholder="Title, e.g. Office address" aria-label="Title" />
              <Textarea value={body} onChange={(e) => setBody(e.target.value)} maxLength={QUICK_REPLY_BODY_MAX} rows={5} placeholder="The message" aria-label="Message" />
              <DialogFooter>
                <Button variant="outline" onClick={async () => { if (await guard.confirmDiscard()) setEditing(null); }} disabled={saving}>Cancel</Button>
                <Button onClick={save} disabled={saving || !title.trim() || !body.trim()}>Save</Button>
              </DialogFooter>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {failed ? (
                <p className="text-sm text-muted-foreground">
                  Couldn&apos;t load quick replies.{" "}
                  <button type="button" className="underline" onClick={() => void reload()}>Try again</button>
                </p>
              ) : list === null ? (
                <p className="text-sm text-muted-foreground">Loading…</p>
              ) : list.length === 0 ? (
                <p className="text-sm text-muted-foreground">No quick replies yet.</p>
              ) : (
                <ul className="max-h-[320px] divide-y overflow-y-auto">
                  {list.map((q) => (
                    <li key={q.id} className="flex items-start gap-2 py-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{q.title}</p>
                        <p className="line-clamp-2 text-xs text-muted-foreground">{q.body}</p>
                      </div>
                      <Button variant="ghost" size="icon" onClick={() => startEdit(q)} aria-label={`Edit ${q.title}`}><PencilSimpleIcon className="h-4 w-4" /></Button>
                      <Button variant="ghost" size="icon" onClick={() => setDeleting(q)} aria-label={`Delete ${q.title}`}><TrashIcon className="h-4 w-4" /></Button>
                    </li>
                  ))}
                </ul>
              )}
              {list !== null && !failed && (
                <div>
                  <Button variant="outline" size="sm" onClick={() => startEdit(null)}><PlusIcon className="mr-1 h-4 w-4" />Add</Button>
                </div>
              )}
            </div>
          )}
        </DialogContent>
      </Dialog>
      {guard.dialog}
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(o) => !o && setDeleting(null)}
        title="Delete this quick reply?"
        description={deleting ? `"${deleting.title}" will be removed for everyone.` : undefined}
        onConfirm={remove}
      />
    </>
  );
}
