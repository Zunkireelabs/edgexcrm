"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { toast } from "sonner";
import {
  CalendarIcon, CheckSquareIcon, EnvelopeSimpleIcon, FileTextIcon, NoteIcon, PaperPlaneTiltIcon, PhoneIcon, PulseIcon, SquaresFourIcon,
} from "@/components/icons";
import { ActivitiesPanel, type ActivitiesPanelRef } from "@/components/dashboard/lead/activities/activities-panel";
import { LogActivityModal } from "@/components/dashboard/lead/activities/log-activity-modal";
import { useEmailThreads } from "@/industries/_shared/features/email/hooks/use-email-threads";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { notifyTaskChanged, TASK_CHANGED_EVENT } from "@/lib/tasks/task-events";
import { ActivityTab } from "../../lead-detail/activity-tab";
import { PANEL_ID, TabBar, tabId, type TabDef } from "../../lead-detail/tab-bar";
import { EmptyState } from "../../lead-detail/ui";
import { TasksTab } from "../../lead-detail/tasks-tab";
import { mergeTasks, sendToggle, type TaskIn, type UnifiedTask } from "../../lead-detail/lib/tasks-merge";
import { usePhone } from "../../lead-detail/lib/use-phone";
import { applicationFeed } from "../lib/application-feed";
import { ApplicationOverview } from "./application-overview";
import type { ActivityType, Application, ApplicationStage, Lead } from "@/types/database";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { formatTime } from "./application-activity-timeline";
import { uploadApplicantDocument } from "../../applicant-documents/upload-document";
import { NoteAddDocuments, NoteAttachmentPicker, NoteDocumentList, type NoteDocument } from "./note-attachment-ui";
import { ApplicationDocumentsList, type ApplicationDocument } from "./application-documents-list";
import { defaultAttachmentType, noteContentFor, type PendingAttachment } from "./note-attachments";
import { EarlierNote, earlierNoteText } from "./earlier-note";
import type { LeadActivity } from "@/lib/supabase/queries";

export interface ApplicationNote {
  id: string;
  application_id: string;
  user_id: string;
  user_email: string;
  content: string;
  created_at: string;
  documents?: NoteDocument[];
}

interface ApplicationTabsProps {
  applicationId: string;
  timeline: LeadActivity[];
  teamMemberEmails: Record<string, string>;
  teamMemberNames?: Record<string, string>;
  currentUserId: string;
  /** The student this application belongs to — documents are stored against the student. */
  leadId: string;
  /** May attach documents to notes (same people who can add notes). */
  canAttach?: boolean;
  /** The application's offer type, used to pre-select the document type. */
  offerType?: string | null;
  /** Owner/admin — may delete any file (anyone else only the files they uploaded). */
  isAdmin?: boolean;
  /** For the Overview (Highlights): the application, its current stage, and the student (emails/calls live on the student). */
  application?: Application;
  stage?: ApplicationStage | null;
  lead?: Lead | null;
  /** Application assignee, else the student's. */
  assigneeId?: string | null;
  /** May edit the student's record (the email composer / log activity are the student's). */
  canEdit?: boolean;
  /**
   * The student card's Note / Task buttons (EDGEX-193): each new object (a fresh `nonce`) switches to the Notes or Tasks
   * tab and puts the cursor in that tab's add box, exactly like the Overview's "add a task" already does.
   */
  request?: { kind: "note" | "task"; nonce: number } | null;
  /** EDGEX-216 item 4: the Overview Stage tile's "Move to <next> →" link (null = no next stage, or no edit rights). */
  nextStageName?: string | null;
  onMoveNext?: () => void;
  /** Opens the application's Edit dialog ("Edit" on the Earlier note, "+ Add agent"). Absent = can't edit. */
  onEditApplication?: () => void;
  /** The application's agent, for the Overview's Agent tile. */
  agentName?: string | null;
}

type Tab = "overview" | "activity" | "tasks" | "notes" | "emails" | "documents" | "calls" | "meetings";

const TAB_LABELS: Record<Tab, string> = {
  overview: "Overview", activity: "Activity", tasks: "Tasks", notes: "Notes", emails: "Emails", documents: "Documents", calls: "Calls", meetings: "Meetings",
};
const TAB_ICONS: Record<Tab, React.ReactNode> = {
  overview: <SquaresFourIcon />, activity: <PulseIcon />, tasks: <CheckSquareIcon />, notes: <NoteIcon />, emails: <EnvelopeSimpleIcon />,
  documents: <FileTextIcon />, calls: <PhoneIcon />, meetings: <CalendarIcon />,
};
const TAB_ORDER: Tab[] = ["overview", "activity", "tasks", "notes", "emails", "documents", "calls", "meetings"];
const noop = () => {};

export function ApplicationTabs({
  applicationId,
  timeline,
  teamMemberEmails,
  teamMemberNames = {},
  currentUserId,
  leadId,
  canAttach = false,
  offerType = null,
  isAdmin = false,
  application,
  stage = null,
  lead = null,
  assigneeId = null,
  canEdit = false,
  request = null,
  nextStageName = null,
  onMoveNext = noop,
  onEditApplication,
  agentName = null,
}: ApplicationTabsProps) {
  const phone = usePhone();
  const hasEmail = getFeatureAccess("education_consultancy", FEATURES.EMAIL);
  const [activeTab, setActiveTab] = useState<Tab>("overview");
  const [notes, setNotes] = useState<ApplicationNote[]>([]);
  const [loadingNotes, setLoadingNotes] = useState(true);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const [docs, setDocs] = useState<ApplicationDocument[]>([]);
  const [loadingDocs, setLoadingDocs] = useState(true);
  const [pending, setPending] = useState<PendingAttachment[]>([]);
  // Set once the note is saved but some of its files failed: "retry" then uploads to THIS note, never a new one.
  const [savedNoteId, setSavedNoteId] = useState<string | null>(null);

  const fetchNotes = useCallback(async (silent = false) => {
    if (!silent) setLoadingNotes(true);
    try {
      const res = await fetch(`/api/v1/applications/${applicationId}/notes`);
      if (res.ok) {
        const json = await res.json();
        setNotes(json.data ?? []);
      }
    } catch {
      toast.error("Couldn't load notes. Try again.");
    } finally {
      setLoadingNotes(false);
    }
  }, [applicationId]);

  // Every file on this application (the student's documents filtered to this application). Best effort: a
  // failed lookup just leaves the Documents tab empty — it never blocks the notes.
  const fetchDocs = useCallback(async () => {
    try {
      const res = await fetch(`/api/v1/leads/${leadId}/documents`);
      if (!res.ok) return;
      const json = await res.json();
      const all = (json.data?.documents ?? []) as (ApplicationDocument & { application_id?: string | null })[];
      setDocs(all.filter((d) => d.application_id === applicationId));
    } catch {
      // keep whatever we had
    } finally {
      setLoadingDocs(false);
    }
  }, [leadId, applicationId]);

  useEffect(() => { fetchNotes(); fetchDocs(); }, [fetchNotes, fetchDocs]);

  // After any change to a file: refresh the notes (their chips) and the Documents tab together.
  const refreshFiles = useCallback(() => {
    fetchNotes(true);
    fetchDocs();
  }, [fetchNotes, fetchDocs]);

  // ── Student-level data shared with the lead page components (emails, calls, meetings, tasks, log activity) ──
  const { threads, setThreads } = useEmailThreads(hasEmail ? leadId : "");
  const panelRef = useRef<ActivitiesPanelRef>(null);
  const taskInputRef = useRef<HTMLInputElement | null>(null);
  const noteInputRef = useRef<HTMLTextAreaElement | null>(null);
  const [logOpen, setLogOpen] = useState(false);
  const [logType, setLogType] = useState<ActivityType>("call");
  const [tasks, setTasks] = useState<TaskIn[] | null>(null);
  const loadTasks = useCallback(() => {
    fetch(`/api/v1/leads/${leadId}/tasks`).then((r) => (r.ok ? r.json() : { data: [] })).then((j) => setTasks((j.data ?? []) as TaskIn[])).catch(() => setTasks((t) => t ?? []));
  }, [leadId]);
  useEffect(() => { loadTasks(); }, [loadTasks]);
  useEffect(() => {
    window.addEventListener(TASK_CHANGED_EVENT, loadTasks);
    return () => window.removeEventListener(TASK_CHANGED_EVENT, loadTasks);
  }, [loadTasks]);
  const merged = useMemo(() => (tasks === null ? null : mergeTasks(tasks, [])), [tasks]);
  const toggleTask = useCallback(async (t: UnifiedTask, done: boolean) => {
    setTasks((prev) => prev && prev.map((x) => (x.id === t.id ? { ...x, status: done ? "done" : "todo" } : x)));
    if (await sendToggle(t, leadId, done)) notifyTaskChanged();
    else {
      setTasks((prev) => prev && prev.map((x) => (x.id === t.id ? { ...x, status: done ? "todo" : "done" } : x)));
      toast.error(done ? "Couldn’t complete the task" : "Couldn’t reopen the task");
    }
  }, [leadId]);
  const goTask = useCallback(() => { setActiveTab("tasks"); setTimeout(() => taskInputRef.current?.focus(), 60); }, []);
  const goNote = useCallback(() => { setActiveTab("notes"); setTimeout(() => noteInputRef.current?.focus(), 60); }, []);
  // The student card's Note / Task buttons: open the tab, bring it into view (the page is stacked on narrow screens), focus the add box.
  useEffect(() => {
    if (!request) return;
    if (request.kind === "task") goTask(); else goNote();
    document.getElementById(PANEL_ID)?.scrollIntoView?.({ block: "nearest" });
  }, [request, goTask, goNote]);

  const feed = useMemo(() => applicationFeed(timeline, teamMemberNames, teamMemberEmails), [timeline, teamMemberNames, teamMemberEmails]);
  const memberNames = useMemo(() => ({ ...teamMemberEmails, ...teamMemberNames }), [teamMemberEmails, teamMemberNames]);
  const openTasks = merged ? merged.filter((t) => !t.done).length : null;
  // The note saved on the application itself, pinned first in Notes and counted there (EDGEX-216 B2).
  const earlierNote = earlierNoteText(application?.notes);

  // Same rule as the lead page: a loaded zero shows as 0, only "still loading" (null) shows no count.
  const defs: TabDef<Tab>[] = useMemo(() => {
    const count: Partial<Record<Tab, number | null>> = {
      activity: feed.length, tasks: openTasks, notes: loadingNotes ? null : notes.length + (earlierNote ? 1 : 0), documents: loadingDocs ? null : docs.length,
    };
    return TAB_ORDER.map((id) => ({ id, label: TAB_LABELS[id], icon: TAB_ICONS[id], count: count[id] ?? null }));
  }, [feed.length, openTasks, notes.length, docs.length, loadingNotes, loadingDocs, earlierNote]);

  function addFiles(files: File[]) {
    setPending((prev) => [
      ...prev,
      ...files.map((file) => ({
        id: crypto.randomUUID(),
        file,
        type: defaultAttachmentType(offerType),
        name: "",
      })),
    ]);
  }

  async function handleAddNote() {
    const retrying = savedNoteId !== null;
    const content = noteContentFor(draft, pending);
    if (!retrying && !content) return;
    setSaving(true);
    try {
      let noteId = savedNoteId;
      if (!noteId) {
        // 1. Save the note first, so its id exists for the files to be attached to.
        const res = await fetch(`/api/v1/applications/${applicationId}/notes`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content }),
        });
        if (!res.ok) throw new Error("Couldn't add note. Try again.");
        const { data } = await res.json();
        noteId = (data as ApplicationNote).id;
        setNotes((prev) => [{ ...(data as ApplicationNote), documents: [] }, ...prev]);
        setDraft("");
      }

      // 2. Upload each file through the safe flow (the record is only saved once the file is confirmed in storage).
      const failed: PendingAttachment[] = [];
      for (const item of pending) {
        const result = await uploadApplicantDocument({
          leadId,
          file: item.file,
          documentType: item.type,
          name: item.name,
          applicationId,
          applicationNoteId: noteId,
        });
        if (!result.ok) failed.push({ ...item, error: result.message });
      }
      setPending(failed);
      // Set together with the failed list (before the refresh below), so the retry state never lags the message.
      setSavedNoteId(failed.length > 0 ? noteId : null);
      if (pending.length > 0) await Promise.all([fetchNotes(true), fetchDocs()]);

      if (failed.length > 0) {
        toast.error(`Note saved, but ${failed.length} file${failed.length === 1 ? "" : "s"} did not upload. Retry below.`);
      } else {
        if (pending.length > 0) toast.success(retrying ? "Documents attached" : "Note added with documents");
      }
    } catch {
      toast.error("Couldn't add note. Try again.");
    } finally {
      setSaving(false);
    }
  }

  function discardFailedFiles() {
    setPending([]);
    setSavedNoteId(null);
  }

  function nameFor(userId: string, email: string) {
    if (userId === currentUserId) return "you";
    return teamMemberNames[userId] || teamMemberEmails[userId] || email;
  }

  const panel = (forced: "emails" | "calls" | "meetings") => (
    <div className="px-4 pb-4 pt-1">
      <h3 className="m-0 mt-3 mb-2 px-1 text-[14px] font-medium leading-5 text-black/[.63]">{TAB_LABELS[forced]}</h3>
      {/* The student's own panel (emails, calls and meetings are recorded on the student, not on one application). */}
      <ActivitiesPanel
        ref={panelRef} forcedTab={forced} leadId={leadId} notes={[]} systemActivities={[]} teamMemberEmails={teamMemberEmails} teamMemberNames={teamMemberNames}
        isAdmin={isAdmin} canEdit={canEdit} canManageNotes={false} onNotesChange={noop} checklists={[]} onChecklistsChange={noop} currentUserId={currentUserId}
        industryId="education_consultancy" leadEmail={lead?.email ?? null} leadFirstName={lead?.first_name ?? null} leadLastName={lead?.last_name ?? null}
        threads={threads} setThreads={setThreads} threadsLoading={false}
        emailsEmpty={forced === "emails" ? ({ canCompose, compose, logPast }) => (
          <EmptyState
            icon={<EnvelopeSimpleIcon />} title="No emails yet"
            line={canCompose ? "Compose an email to this student, or log a past one." : "Log emails to keep track of your communication with this student."}
            cta={canCompose ? "Compose email" : "Log past email"} onCta={canCompose ? compose : logPast}
          />
        ) : undefined}
      />
    </div>
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <TabBar<Tab> tabs={defs} active={activeTab} onSelect={setActiveTab} scroll={phone} ariaLabel="Application sections" maxVisible={4} />
      <div id={PANEL_ID} role="tabpanel" aria-labelledby={tabId(activeTab)} tabIndex={0} className="min-h-0 flex-1 outline-none">
        {activeTab === "overview" && application && (
          <ApplicationOverview
            application={application} stage={stage} feed={feed} tasks={merged} documentCount={loadingDocs ? null : docs.length}
            assigneeId={assigneeId} currentUserId={currentUserId} memberNames={memberNames}
            goTab={setActiveTab} onAddTask={goTask}
            onCompleteTask={(key) => { const t = merged?.find((x) => x.key === key); if (t) void toggleTask(t, true); }}
            nextStageName={nextStageName} onMoveNext={onMoveNext}
            earlierNote={earlierNote} notes={loadingNotes ? null : notes} onAddNote={goNote} onEditApplication={onEditApplication}
            agentName={agentName}
          />
        )}

        {activeTab === "activity" && (
          <ActivityTab
            feed={feed} currentUserId={currentUserId}
            onLog={(t) => { setLogType(t); setLogOpen(true); }} onAddNote={() => setActiveTab("notes")}
          />
        )}

        {activeTab === "tasks" && (
          <TasksTab
            items={merged} leadId={leadId} currentUserId={currentUserId} composerRef={taskInputRef} onToggle={(t, d) => void toggleTask(t, d)}
            onOpen={(t) => { if (t.source === "task") window.location.assign(`/tasks/${t.id}`); }} onCreated={loadTasks}
          />
        )}

      {activeTab === "notes" && (
        <div className="px-4 pb-4 pt-1">
          <h3 className="m-0 mt-3 mb-2 px-1 text-[14px] font-medium leading-5 text-black/[.63]">Notes</h3>
          <div className="space-y-3">
          <div className="space-y-2 rounded-[12px] p-3 shadow-[inset_0_0_0_1px_#eeeff1]">
            <Textarea
              ref={noteInputRef}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder="Add a note..."
              rows={3}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") handleAddNote();
              }}
            />
            {canAttach && (
              <NoteAttachmentPicker
                items={pending}
                disabled={saving}
                onAdd={addFiles}
                onChange={(id, patch) => setPending((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch, error: undefined } : p)))}
                onRemove={(id) => setPending((prev) => prev.filter((p) => p.id !== id))}
              />
            )}
            {savedNoteId && (
              <div className="rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-900 flex items-center justify-between gap-2">
                <span>Your note was saved. {pending.length} file{pending.length === 1 ? "" : "s"} did not upload.</span>
                <button type="button" className="underline underline-offset-2 shrink-0" onClick={discardFailedFiles} disabled={saving}>
                  Discard files
                </button>
              </div>
            )}
            <div className="flex items-center justify-between">
              <span className="text-[12px] text-black/50">⌘+Enter to save</span>
              <Button
                size="sm"
                onClick={handleAddNote}
                disabled={saving || (savedNoteId ? pending.length === 0 : !noteContentFor(draft, pending))}
              >
                <PaperPlaneTiltIcon className="h-3.5 w-3.5 mr-1.5" />
                {saving ? "Saving…" : savedNoteId ? `Retry upload (${pending.length})` : "Add Note"}
              </Button>
            </div>
          </div>

          {earlierNote && <EarlierNote text={earlierNote} onEdit={onEditApplication} />}

          {loadingNotes ? (
            <p className="m-0 py-4 text-center text-[13px] text-black/50">Loading…</p>
          ) : notes.length === 0 ? (
            earlierNote ? null : 
            <EmptyState icon={<NoteIcon />} title="No notes yet" line="Notes you add stay with this application for your whole team." />
          ) : (
            <div className="space-y-2">
              {notes.map((note) => (
                <div key={note.id} className="rounded-[12px] p-3 shadow-[inset_0_0_0_1px_#eeeff1]">
                  <p className="m-0 whitespace-pre-wrap text-[14px] leading-5 text-[#101112]">{note.content}</p>
                  <NoteDocumentList
                    documents={note.documents ?? []}
                    currentUserId={currentUserId}
                    isAdmin={isAdmin}
                    canManage={canAttach}
                    onChanged={refreshFiles}
                  />
                  {canAttach && (
                    <NoteAddDocuments
                      noteId={note.id}
                      applicationId={applicationId}
                      leadId={leadId}
                      offerType={offerType}
                      onUploaded={refreshFiles}
                    />
                  )}
                  <p className="m-0 mt-1.5 text-[12px] text-black/50">
                    {nameFor(note.user_id, note.user_email)} · {formatTime(note.created_at)}
                  </p>
                </div>
              ))}
            </div>
          )}
          </div>
        </div>
      )}

      {activeTab === "documents" && (
        <div className="px-4 pb-4 pt-1">
          <h3 className="m-0 mt-3 mb-2 px-1 text-[14px] font-medium leading-5 text-black/[.63]">Documents</h3>
          <ApplicationDocumentsList
          docs={docs}
          loading={loadingDocs}
          currentUserId={currentUserId}
          isAdmin={isAdmin}
          canManage={canAttach}
          onChanged={refreshFiles}
        />
        </div>
      )}

        {activeTab === "emails" && (hasEmail ? panel("emails") : (
          <p className="px-4 py-10 text-center text-sm text-muted-foreground">Emails aren&apos;t available for this workspace.</p>
        ))}
        {activeTab === "calls" && panel("calls")}
        {activeTab === "meetings" && panel("meetings")}
      </div>

      <LogActivityModal open={logOpen} onOpenChange={setLogOpen} leadId={leadId} activityType={logType} onActivityLogged={noop} />
    </div>
  );
}
