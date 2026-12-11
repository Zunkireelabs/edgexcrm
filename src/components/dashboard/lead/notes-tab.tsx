"use client";

import { mergeNewestFirst } from "./merge-timeline";
import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  ClockIcon,
  PaperPlaneTiltIcon,
  PencilSimpleIcon,
  XIcon,
  CheckIcon,
} from "@/components/icons";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import type { LeadNote } from "@/types/database";
import { formatDate, formatTime } from "@/lib/date";

interface MentionUser {
  user_id: string;
  name: string | null;
  email: string;
}

/** The label inserted/matched for a mention — real name when known, else email. */
function mentionLabel(u: MentionUser): string {
  return u.name || u.email;
}

interface NotesTabProps {
  leadId: string;
  notes: LeadNote[];
  onNotesChange: (notes: LeadNote[]) => void;
  teamMemberNames?: Record<string, string>;
  teamMemberEmails?: Record<string, string>;
  /** Auth user id of the viewer — own notes render chat-style on the right. */
  currentUserId?: string;
  /** owner/admin, a branch-manager, or the lead's own-scope assignee — may edit any note on this lead. */
  canManageNotes?: boolean;
  /**
   * Other entries shown in the SAME list, in date order with the notes: the calls and meetings logged for the lead
   * (they used to have tabs of their own). Each is already rendered by the caller; `at` orders it.
   */
  extraEntries?: { id: string; at: string; node: React.ReactNode }[];
}

/** Resolve a note author's display name: real name → team email → stored email. */
function resolveAuthor(
  note: LeadNote,
  teamMemberNames: Record<string, string>,
  teamMemberEmails: Record<string, string>,
): string {
  return (
    teamMemberNames[note.user_id] ||
    teamMemberEmails[note.user_id] ||
    note.user_email
  );
}

export interface NotesTabRef {
  focusComposer: () => void;
}

export const NotesTab = forwardRef<NotesTabRef, NotesTabProps>(
  function NotesTab(
    { leadId, notes, onNotesChange, teamMemberNames = {}, teamMemberEmails = {}, currentUserId, extraEntries = [] },
    ref,
  ) {
    const router = useRouter();
    const textareaRef = useRef<HTMLTextAreaElement>(null);
    const [newNote, setNewNote] = useState("");
    const [adding, setAdding] = useState(false);

    // @mention picker state
    const [mentionUsers, setMentionUsers] = useState<MentionUser[]>([]);
    const [mentionOpen, setMentionOpen] = useState(false);
    const [mentionQuery, setMentionQuery] = useState("");
    const [mentionStart, setMentionStart] = useState<number | null>(null);
    // Never fail silently: a failed load shows a hint, an empty list says so on "@".
    const [mentionLoad, setMentionLoad] = useState<"loading" | "ok" | "failed">("loading");
    const [activeIdx, setActiveIdx] = useState(0);

    useImperativeHandle(ref, () => ({
      focusComposer: () => {
        textareaRef.current?.focus();
      },
    }));

    // Load the people who can be mentioned on this lead (branch + assignees + collaborators).
    useEffect(() => {
      let cancelled = false;
      setMentionLoad("loading");
      fetch(`/api/v1/leads/${leadId}/mentionable-users`)
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error(String(r.status)))))
        .then((json) => {
          if (cancelled) return;
          setMentionUsers(Array.isArray(json?.data) ? (json.data as MentionUser[]) : []);
          setMentionLoad("ok");
        })
        .catch(() => {
          if (!cancelled) setMentionLoad("failed");
        });
      return () => {
        cancelled = true;
      };
    }, [leadId]);

    // Labels of all mentionable users — used to highlight @mentions in saved notes.
    const mentionLabels = useMemo(() => mentionUsers.map(mentionLabel), [mentionUsers]);

    const mentionMatches = useMemo(() => {
      const q = mentionQuery.trim().toLowerCase();
      const list = q
        ? mentionUsers.filter(
            (u) =>
              (u.name || "").toLowerCase().includes(q) ||
              u.email.toLowerCase().includes(q),
          )
        : mentionUsers;
      return list.slice(0, 6);
    }, [mentionUsers, mentionQuery]);

    // Detect an active "@query" right before the cursor (no spaces in the query,
    // so an already-inserted "@Full Name " never re-triggers the picker).
    const syncMentionState = (value: string, cursor: number) => {
      const upto = value.slice(0, cursor);
      const at = upto.lastIndexOf("@");
      if (at < 0) {
        setMentionOpen(false);
        return;
      }
      const charBefore = at > 0 ? upto[at - 1] : " ";
      const validStart = at === 0 || /\s/.test(charBefore);
      const query = upto.slice(at + 1);
      if (!validStart || /\s/.test(query) || query.length > 40) {
        setMentionOpen(false);
        return;
      }
      setMentionStart(at);
      setMentionQuery(query);
      setActiveIdx(0);
      setMentionOpen(true);
    };

    const selectMention = (u: MentionUser) => {
      if (mentionStart === null) return;
      const label = mentionLabel(u);
      const before = newNote.slice(0, mentionStart);
      const after = newNote.slice(mentionStart + 1 + mentionQuery.length);
      const inserted = `@${label} `;
      setNewNote(before + inserted + after);
      setMentionOpen(false);
      setMentionStart(null);
      setMentionQuery("");
      const caret = before.length + inserted.length;
      setTimeout(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(caret, caret);
        }
      }, 0);
    };

    const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      const value = e.target.value;
      setNewNote(value);
      syncMentionState(value, e.target.selectionStart ?? value.length);
    };

    const handleAddNote = async () => {
      const content = newNote.trim();
      if (!content) return;
      setAdding(true);

      try {
        // Which mentionable users are referenced as @Label in the text.
        const mentioned_user_ids = mentionUsers
          .filter((u) => content.includes(`@${mentionLabel(u)}`))
          .map((u) => u.user_id);

        const res = await fetch(`/api/v1/leads/${leadId}/notes`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content, mentioned_user_ids }),
        });
        if (!res.ok) throw new Error("request failed");
        const json = await res.json();

        onNotesChange([json.data as LeadNote, ...notes]);
        setNewNote("");
        setMentionOpen(false);
        // Refresh server data so the "Added a note" entry appears in the
        // Activity timeline without a manual reload.
        router.refresh();
        toast.success(
          mentioned_user_ids.length ? "Note added · people notified" : "Note added",
        );
      } catch {
        toast.error("Couldn't add note. Try again.");
      } finally {
        setAdding(false);
      }
    };

    const handleNoteEdited = (updated: LeadNote) => {
      onNotesChange(notes.map((n) => (n.id === updated.id ? updated : n)));
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (mentionOpen && mentionMatches.length > 0) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setActiveIdx((i) => (i + 1) % mentionMatches.length);
          return;
        }
        if (e.key === "ArrowUp") {
          e.preventDefault();
          setActiveIdx((i) => (i - 1 + mentionMatches.length) % mentionMatches.length);
          return;
        }
        if (e.key === "Enter" || e.key === "Tab") {
          e.preventDefault();
          selectMention(mentionMatches[activeIdx]);
          return;
        }
        if (e.key === "Escape") {
          e.preventDefault();
          setMentionOpen(false);
          return;
        }
      }
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        handleAddNote();
      }
    };

    return (
      <div className="space-y-4">
        {/* Note Composer */}
        <Card className="shadow-none rounded-lg py-0">
          <CardContent className="p-4 pb-4">
            <div className="space-y-3">
              <div className="relative">
                <Textarea
                  ref={textareaRef}
                  placeholder="Add a note... (type @ to mention)"
                  value={newNote}
                  onChange={handleChange}
                  onKeyDown={handleKeyDown}
                  onBlur={() => setTimeout(() => setMentionOpen(false), 120)}
                  className="min-h-[100px] resize-none"
                />
                {mentionOpen && mentionMatches.length > 0 && (
                  <div className="absolute left-2 right-2 top-11 z-50 max-h-[150px] overflow-auto rounded-md border bg-popover shadow-lg">
                    {mentionMatches.map((u, i) => (
                      <button
                        type="button"
                        key={u.user_id}
                        onMouseDown={(e) => {
                          e.preventDefault();
                          selectMention(u);
                        }}
                        className={`flex w-full items-center gap-2 px-3 py-1.5 text-left text-sm ${
                          i === activeIdx ? "bg-accent" : "hover:bg-accent"
                        }`}
                      >
                        <span className="h-6 w-6 rounded-full bg-primary/10 flex items-center justify-center text-[10px] font-medium text-primary shrink-0">
                          {getInitials(u.name || u.email)}
                        </span>
                        <span className="flex-1 min-w-0">
                          <span className="block truncate font-medium">{u.name || u.email}</span>
                          {u.name && (
                            <span className="block truncate text-xs text-muted-foreground">
                              {u.email}
                            </span>
                          )}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
                {mentionOpen && mentionLoad === "ok" && mentionUsers.length === 0 && (
                  <div className="absolute left-2 right-2 top-11 z-50 rounded-md border bg-popover px-3 py-1.5 text-sm text-muted-foreground shadow-lg">
                    No one to mention
                  </div>
                )}
              </div>
              <div className="flex items-center justify-between">
                <p className="text-xs text-muted-foreground">
                  {mentionLoad === "failed" ? "Couldn't load people to mention" : "Type @ to mention"} · ⌘+Enter to save
                </p>
                <Button
                  size="sm"
                  onClick={handleAddNote}
                  disabled={adding || !newNote.trim()}
                >
                  <PaperPlaneTiltIcon className="h-4 w-4 mr-2" />
                  {adding ? "Adding..." : "Add Note"}
                </Button>
              </div>
            </div>
          </CardContent>
        </Card>

        {/* Notes Timeline */}
        {notes.length === 0 && extraEntries.length === 0 ? (
          <Card className="shadow-none rounded-lg py-0">
            <CardContent className="p-8 pb-8 text-center">
              <p className="text-muted-foreground">No notes yet</p>
              <p className="text-sm text-muted-foreground mt-1">
                Add the first note above
              </p>
            </CardContent>
          </Card>
        ) : (
          <div className="space-y-3">
            {mergeNewestFirst(
              notes.map((n) => ({ at: n.created_at, note: n })),
              extraEntries
            ).map((item) =>
              item.source === "primary" ? (
                <NoteCard
                  key={item.entry.note.id}
                  leadId={leadId}
                  note={item.entry.note}
                  teamMemberNames={teamMemberNames}
                  teamMemberEmails={teamMemberEmails}
                  currentUserId={currentUserId}
                  mentionLabels={mentionLabels}
                  onEdited={handleNoteEdited}
                />
              ) : (
                <div key={item.entry.id}>{item.entry.node}</div>
              )
            )}
          </div>
        )}
      </div>
    );
  }
);

function NoteCard({
  leadId,
  note,
  teamMemberNames,
  teamMemberEmails,
  currentUserId,
  mentionLabels,
  onEdited,
}: {
  leadId: string;
  note: LeadNote;
  teamMemberNames: Record<string, string>;
  teamMemberEmails: Record<string, string>;
  currentUserId?: string;
  mentionLabels: string[];
  onEdited: (updated: LeadNote) => void;
}) {
  const authorName = resolveAuthor(note, teamMemberNames, teamMemberEmails);
  const initials = getInitials(authorName);
  // Uniform note styling for all authors; isOwn only gates the edit affordance.
  const isOwn = !!currentUserId && note.user_id === currentUserId;
  const withinEditWindow = (Date.now() - new Date(note.created_at).getTime()) < 15 * 60 * 1000;
  const canEditThisNote = isOwn && withinEditWindow;

  const [isEditing, setIsEditing] = useState(false);
  const [draft, setDraft] = useState(note.content);
  const [saving, setSaving] = useState(false);

  const startEdit = () => {
    setDraft(note.content);
    setIsEditing(true);
  };

  const cancelEdit = () => {
    setIsEditing(false);
    setDraft(note.content);
  };

  const saveEdit = async () => {
    const content = draft.trim();
    if (!content || content === note.content) {
      setIsEditing(false);
      return;
    }
    setSaving(true);
    try {
      const res = await fetch(`/api/v1/leads/${leadId}/notes/${note.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content }),
      });
      if (!res.ok) throw new Error("request failed");
      const json = await res.json();
      onEdited(json.data as LeadNote);
      setIsEditing(false);
      toast.success("Note updated");
    } catch {
      toast.error("Couldn't edit note. Try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex justify-start">
      <Card className="shadow-none rounded-lg py-0 w-full">
        <CardContent className="p-4 pb-4">
          <div className="flex gap-3">
            <div className="h-8 w-8 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
              <span className="text-xs font-medium text-primary">{initials}</span>
            </div>
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-1.5 justify-start">
                <span className="text-sm font-medium truncate">{authorName}</span>
                {canEditThisNote && !isEditing && (
                  <button
                    type="button"
                    onClick={startEdit}
                    className="text-muted-foreground hover:text-foreground"
                    aria-label="Edit note"
                  >
                    <PencilSimpleIcon className="h-3 w-3" />
                  </button>
                )}
              </div>
              {isEditing ? (
                <div className="mt-1 space-y-2">
                  <Textarea
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    className="min-h-[80px] resize-none text-sm"
                    autoFocus
                  />
                  <div className="flex items-center gap-2 justify-end">
                    <Button variant="ghost" size="sm" onClick={cancelEdit} disabled={saving}>
                      <XIcon className="h-3.5 w-3.5 mr-1" />
                      Cancel
                    </Button>
                    <Button size="sm" onClick={saveEdit} disabled={saving || !draft.trim()}>
                      <CheckIcon className="h-3.5 w-3.5 mr-1" />
                      {saving ? "Saving..." : "Save"}
                    </Button>
                  </div>
                </div>
              ) : (
                <p className="text-sm text-foreground mt-1 whitespace-pre-wrap">
                  {renderWithMentions(note.content, mentionLabels)}
                </p>
              )}
              {/* Exact date + time — always visible, aligned to the bubble side */}
              <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-muted-foreground/70 justify-start">
                <ClockIcon className="h-3 w-3 shrink-0" />
                <span>{formatExactStamp(note.created_at)}</span>
                {note.edited_at && (
                  <span className="italic">· Edited</span>
                )}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function getInitials(nameOrEmail: string): string {
  // For an email, derive from the local-part; for a real name, from the words.
  const base = nameOrEmail.includes("@") ? nameOrEmail.split("@")[0] : nameOrEmail;
  const parts = base.trim().split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return (parts[0][0] + parts[1][0]).toUpperCase();
  }
  return base.substring(0, 2).toUpperCase();
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Render note text, wrapping any "@<known member>" as a styled mention chip. */
function renderWithMentions(content: string, labels: string[]): React.ReactNode {
  const known = [...new Set(labels.filter(Boolean))].sort((a, b) => b.length - a.length);
  if (known.length === 0) return content;

  const re = new RegExp(`@(${known.map(escapeRegExp).join("|")})`, "g");
  const out: React.ReactNode[] = [];
  let last = 0;
  let key = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    if (m.index > last) out.push(content.slice(last, m.index));
    out.push(
      <span
        key={key++}
        className="rounded bg-ds-accent/10 px-1 font-medium text-ds-accent"
      >
        @{m[1]}
      </span>,
    );
    last = m.index + m[0].length;
  }
  if (last < content.length) out.push(content.slice(last));
  return out;
}

// Visible exact stamp: "Jun 23, 2026 · 2:42 PM".
function formatExactStamp(dateString: string): string {
  return `${formatDate(dateString)} · ${formatTime(dateString)}`;
}
