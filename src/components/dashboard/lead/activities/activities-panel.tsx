"use client";

import { useState, useEffect, useMemo, useCallback, useRef, useImperativeHandle, forwardRef } from "react";
import { SectionHeading } from "@/components/ui/section-heading";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  PhoneIcon,
  EnvelopeSimpleIcon,
  CalendarIcon,
  ClockIcon,
  FileTextIcon,
  CheckSquareIcon,
  CaretDownIcon,
  ArrowRightIcon,
  ArchiveIcon,
  CheckCircleIcon,
  PencilSimpleIcon,
  UsersIcon,
  UserMinusIcon,
  UserPlusIcon,
  GitMergeIcon,
  CheckIcon,
  PaperclipIcon,
} from "@/components/icons";
import type { Icon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { AiWrittenBadge } from "@/components/dashboard/ai-written-badge";
import {
  Collapsible,
  CollapsibleTrigger,
  CollapsibleContent,
} from "@/components/ui/collapsible";
import type { LeadSubmission } from "@/types/database";
import { toast } from "sonner";
import type { LeadActivityRecord, ActivityType, LeadNote, LeadChecklist } from "@/types/database";
import type { LeadActivity } from "@/lib/supabase/queries";
import { ActivityCard } from "./activity-card";
import { LogActivityModal } from "./log-activity-modal";
import { NotesTab, type NotesTabRef } from "../notes-tab";
import { ChecklistCard } from "../management-panel";
import { TaskList, type TaskListRef } from "@/components/dashboard/tasks/task-list";
import { type EmailThread, type Email } from "@/industries/_shared/features/email/hooks/use-email-threads";
import { useConnectedInboxes } from "@/industries/_shared/features/email/hooks/use-connected-inboxes";
import { useCompanySender } from "@/industries/_shared/features/email/hooks/use-company-sender";
import { getFeatureAccess } from "@/industries/_loader";
import { changedFieldLabels } from "./describe-audit-event";
import { describeSubmission, humanizeIntakeValue } from "./lead-activity-labels";
import {
  applicationParts, directDocumentItems, feedDocumentLine, hideAutoAttachedText,
  type DirectDocumentItem, type FeedDocument,
} from "./application-feed-labels";
import { openFeedDocument } from "./open-feed-document";
import { FEATURES } from "@/industries/_registry";
import { LeadCadenceStrip } from "@/industries/_shared/features/outreach/ui/lead-cadence-strip";
import { LeadSubscriptionsTab } from "@/industries/_shared/features/outreach/ui/lead-subscriptions-tab";
import { ApplicantDocumentsCard } from "@/industries/education-consultancy/features/applicant-documents/documents-card";
import { useConfirm } from "@/components/ui/confirm-dialog";

// Lazy-load compose dialog so TipTap only loads when the modal is opened
const ComposeEmailDialog = dynamic(
  () =>
    import(
      "@/industries/_shared/features/email/components/compose-email-dialog"
    ).then((m) => m.ComposeEmailDialog),
  { ssr: false },
);

// Lazy-load thread card
const EmailThreadCard = dynamic(
  () =>
    import(
      "@/industries/_shared/features/email/components/email-thread-card"
    ).then((m) => m.EmailThreadCard),
  { ssr: false },
);

type SubTab = "all" | "notes" | "emails" | "calls" | "tasks" | "meetings" | "documents" | "subscribed";

interface ActivitiesPanelProps {
  leadId: string;
  notes: LeadNote[];
  systemActivities: LeadActivity[];
  teamMemberEmails: Record<string, string>;
  teamMemberNames: Record<string, string>;
  isAdmin: boolean;
  canEdit?: boolean;
  canManageNotes?: boolean;
  onNotesChange: (notes: LeadNote[]) => void;
  checklists: LeadChecklist[];
  onChecklistsChange: (checklists: LeadChecklist[]) => void;
  currentUserId: string;
  industryId?: string | null;
  leadEmail?: string | null;
  leadFirstName?: string | null;
  leadLastName?: string | null;
  threads: EmailThread[];
  setThreads: React.Dispatch<React.SetStateAction<EmailThread[]>>;
  threadsLoading: boolean;
  /** Gates whether a project-linked task's chip links to the cockpit — resolved server-side via getFeatureAccess, never re-derived here. */
  projectBoardEnabled?: boolean;
  /** Renders ONE sub-tab body without the sub-tab row (the education lead detail owns its own tab row and shows Emails this way). */
  forcedTab?: SubTab;
  /** Keeps a host's own merged feed in sync with what this panel logs / deletes. */
  onActivityLogged?: (activity: LeadActivityRecord) => void;
  onActivityDeleted?: (activityId: string) => void;
  /** Host-provided empty state for the Emails body (no threads, no logged emails). Gets the panel's own compose / log actions. */
  emailsEmpty?: (a: { canCompose: boolean; compose: () => void; logPast: () => void }) => React.ReactNode;
}

const SUB_TABS: { id: SubTab; label: string; icon: React.ReactNode }[] = [
  { id: "all", label: "Activity", icon: <ClockIcon className="h-4 w-4" /> },
  { id: "notes", label: "Notes", icon: <FileTextIcon className="h-4 w-4" /> },
  { id: "emails", label: "Emails", icon: <EnvelopeSimpleIcon className="h-4 w-4" /> },
  { id: "calls", label: "Calls", icon: <PhoneIcon className="h-4 w-4" /> },
  { id: "tasks", label: "Tasks", icon: <CheckSquareIcon className="h-4 w-4" /> },
  { id: "meetings", label: "Meetings", icon: <CalendarIcon className="h-4 w-4" /> },
  // Last in the row (client request, Oct 2026). Only shown where the tenant has the documents feature.
  { id: "documents", label: "Documents", icon: <FileTextIcon className="h-4 w-4" /> },
  // Everything the lead is subscribed to: outreach sequences (running / queued / past) and campaigns. Only where Outreach exists.
  { id: "subscribed", label: "Subscribed", icon: <EnvelopeSimpleIcon className="h-4 w-4" /> },
];

export interface ActivitiesPanelRef {
  /** Switch to the Notes sub-tab; pass true to also focus the composer. */
  openNotes: (focus?: boolean) => void;
  /** Switch to the Tasks sub-tab; pass true to also expand the task composer. */
  openTasks: (focus?: boolean) => void;
  /** Switch to the Documents sub-tab (only exists for tenants with the documents feature). */
  openDocuments: () => void;
  /** Open the Compose email dialog (a fresh email, not a reply). */
  openCompose: () => void;
}

/**
 * Education tenants (client request, Oct 2026) log and list Calls and Meetings inside Notes, with no tabs of their own.
 * Every other industry keeps the Calls and Meetings tabs it has today: this panel is shared by all of them.
 */
const callsAndMeetingsInNotes = (industryId?: string | null) => industryId === "education_consultancy";

export const ActivitiesPanel = forwardRef<ActivitiesPanelRef, ActivitiesPanelProps>(
  function ActivitiesPanel({
  leadId,
  notes,
  systemActivities,
  teamMemberEmails,
  teamMemberNames,
  isAdmin,
  canEdit,
  canManageNotes,
  onNotesChange,
  checklists,
  onChecklistsChange,
  currentUserId,
  industryId,
  leadEmail,
  leadFirstName,
  leadLastName,
  threads,
  setThreads,
  threadsLoading,
  projectBoardEnabled,
  forcedTab,
  onActivityLogged,
  onActivityDeleted,
  emailsEmpty,
}: ActivitiesPanelProps, ref) {
  const { confirm, confirmDialog } = useConfirm();
  const [activeTab, setActiveTab] = useState<SubTab>(forcedTab ?? "all");
  const notesTabRef = useRef<NotesTabRef>(null);
  const taskListRef = useRef<TaskListRef>(null);

  useImperativeHandle(ref, () => ({
    openNotes: (focus = false) => {
      setActiveTab("notes");
      if (focus) {
        setTimeout(() => notesTabRef.current?.focusComposer(), 50);
      }
    },
    openDocuments: () => setActiveTab("documents"),
    openCompose: () => { setReplyContext(null); setComposeOpen(true); },
    openTasks: (focus = false) => {
      setActiveTab("tasks");
      if (focus) {
        setTimeout(() => taskListRef.current?.focusComposer(), 50);
      }
    },
  }));
  const [loggedActivities, setLoggedActivities] = useState<LeadActivityRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [modalOpen, setModalOpen] = useState(false);
  const [modalType, setModalType] = useState<ActivityType>("call");
  const [composeOpen, setComposeOpen] = useState(false);
  const [replyContext, setReplyContext] = useState<{ thread: EmailThread; lastMessage: Email } | null>(null);
  const [appNotes, setAppNotes] = useState<
    {
      id: string;
      notes: string;
      created_at: string;
      updated_at: string | null;
      university_name: string | null;
      program_name: string | null;
      created_by: string | null;
      notes_updated_by: string | null;
      notes_updated_at: string | null;
    }[]
  >([]);
  // Notes-tab entries (application_notes) across all of this lead's applications,
  // flattened and tagged with the application they belong to.
  const [appNoteEntries, setAppNoteEntries] = useState<
    {
      id: string;
      application_id: string;
      content: string;
      user_id: string | null;
      created_at: string;
      university_name: string | null;
      program_name: string | null;
      /** Files attached to this note (so the feed can show what was attached). */
      documents: FeedDocument[];
    }[]
  >([]);
  // Files added straight to an application (no note) — each shows as its own "Document added" entry.
  const [appDirectDocs, setAppDirectDocs] = useState<DirectDocumentItem[]>([]);

  const hasEmail = getFeatureAccess(industryId, FEATURES.EMAIL);
  const hasOutreach = getFeatureAccess(industryId, FEATURES.OUTREACH);
  const mergedIntoNotes = callsAndMeetingsInNotes(industryId);
  const documentsEnabled = getFeatureAccess(industryId, FEATURES.APPLICANT_DOCUMENTS);
  const visibleTabs = SUB_TABS.filter((t) => {
    if (t.id === "documents") return documentsEnabled;
    if (t.id === "subscribed") return hasOutreach;
    if (mergedIntoNotes && (t.id === "calls" || t.id === "meetings")) return false;
    return true;
  });


  // Connected inboxes for EmailThreadCard (needed to identify own emails for participant display)
  const { inboxes: ownConnectedInboxes } = useConnectedInboxes();
  // The company address counts as "ours" when labelling who sent a message in a thread.
  const { companySender } = useCompanySender();
  const ownSenderAddresses = companySender
    ? [
        ...ownConnectedInboxes,
        { id: "company", email: companySender.email },
        ...(companySender.no_reply ? [{ id: "no-reply", email: companySender.no_reply.email }] : []),
      ]
    : ownConnectedInboxes;

  // Fetch logged activities
  const fetchActivities = useCallback(async () => {
    try {
      const res = await fetch(`/api/v1/leads/${leadId}/activities`);
      if (res.ok) {
        const json = await res.json();
        setLoggedActivities(json.data || []);
      }
    } catch {
      console.error("Failed to fetch activities");
    } finally {
      setIsLoading(false);
    }
  }, [leadId]);

  // Fetch application notes (education industry only)
  const fetchAppNotes = useCallback(async () => {
    if (industryId !== "education_consultancy") return;
    try {
      const res = await fetch(`/api/v1/leads/${leadId}/applications`);
      if (res.ok) {
        const json = await res.json();
        const apps = (json.data ?? []) as {
          id: string;
          notes: string | null;
          created_at: string;
          updated_at: string | null;
          university_name: string | null;
          program_name: string | null;
          created_by: string | null;
          notes_updated_by: string | null;
          notes_updated_at: string | null;
          application_notes?: {
            id: string;
            application_id: string;
            content: string;
            user_id: string | null;
            created_at: string;
            documents?: FeedDocument[];
          }[];
          application_documents?: FeedDocument[];
        }[];
        setAppNotes(apps.filter((a): a is typeof apps[number] & { notes: string } => Boolean(a.notes && a.notes.trim())));
        setAppNoteEntries(
          apps.flatMap((a) =>
            (a.application_notes ?? []).map((n) => ({
              id: n.id,
              application_id: n.application_id,
              content: n.content,
              user_id: n.user_id,
              created_at: n.created_at,
              university_name: a.university_name,
              program_name: a.program_name ?? null,
              documents: n.documents ?? [],
            }))
          )
        );
        setAppDirectDocs(directDocumentItems(apps));
      }
    } catch {
      // silent — non-critical
    }
  }, [leadId, industryId]);

  useEffect(() => {
    fetchActivities();
    fetchAppNotes();
  }, [fetchActivities, fetchAppNotes]);

  const handleLogActivity = (type: ActivityType) => {
    setModalType(type);
    setModalOpen(true);
  };

  const handleActivityLogged = (activity: LeadActivityRecord) => {
    setLoggedActivities((prev) => [activity, ...prev]);
    onActivityLogged?.(activity);
  };

  const handleDeleteActivity = async (activityId: string) => {
    if (!(await confirm({ title: "Delete this activity?", confirmLabel: "Delete" }))) return;

    try {
      const res = await fetch(`/api/v1/leads/${leadId}/activities/${activityId}`, {
        method: "DELETE",
      });

      if (!res.ok) throw new Error();

      setLoggedActivities((prev) => prev.filter((a) => a.id !== activityId));
      onActivityDeleted?.(activityId);
      toast.success("Activity deleted");
    } catch {
      toast.error("Couldn't delete activity. Try again.");
    }
  };

  const handleReply = (thread: EmailThread, lastMessage: Email) => {
    setReplyContext({ thread, lastMessage });
    setComposeOpen(true);
  };

  const handleSent = (
    result: { thread_id: string; email_id: string },
    optimisticEmail: Email,
  ) => {
    if (replyContext) {
      // Reply: find existing thread and append the new message in-place
      setThreads((prev) =>
        prev.map((t) =>
          t.id === replyContext.thread.id
            ? {
                ...t,
                emails: [...t.emails, optimisticEmail],
                message_count: t.message_count + 1,
                last_message_at: optimisticEmail.sent_at ?? t.last_message_at,
              }
            : t,
        ),
      );
    } else {
      // Fresh compose: prepend a new thread
      const now = new Date().toISOString();
      const matchingInbox = ownConnectedInboxes.find((i) => i.email === optimisticEmail.from_email);
      const newThread: EmailThread = {
        id: result.thread_id,
        connected_email_account_id: matchingInbox?.id ?? null,
        gmail_thread_id: "",
        lead_id: leadId,
        contact_id: null,
        subject: optimisticEmail.subject,
        last_message_at: optimisticEmail.sent_at ?? now,
        message_count: 1,
        emails: [optimisticEmail],
        created_at: now,
        updated_at: now,
      };
      setThreads((prev) => [newThread, ...prev]);
    }
    setReplyContext(null);
  };

  const handleComposeClose = (open: boolean) => {
    setComposeOpen(open);
    if (!open) setReplyContext(null);
  };

  // Filter activities by type
  const filteredActivities = useMemo(() => {
    if (activeTab === "all") return loggedActivities;
    if (activeTab === "calls") return loggedActivities.filter((a) => a.activity_type === "call");
    if (activeTab === "emails") return loggedActivities.filter((a) => a.activity_type === "email");
    if (activeTab === "meetings") return loggedActivities.filter((a) => a.activity_type === "meeting");
    return [];
  }, [loggedActivities, activeTab]);

  // Group by date
  const groupedActivities = useMemo(() => {
    const groups: Record<string, LeadActivityRecord[]> = {};

    for (const activity of filteredActivities) {
      const date = new Date(activity.created_at);
      const dateKey = date.toLocaleDateString("en-US", { month: "long", year: "numeric" });

      if (!groups[dateKey]) {
        groups[dateKey] = [];
      }
      groups[dateKey].push(activity);
    }

    return groups;
  }, [filteredActivities]);

  const loggedEmailActivities = useMemo(
    () => loggedActivities.filter((a) => a.activity_type === "email"),
    [loggedActivities],
  );

  const unreadEmailCount = useMemo(
    () =>
      threads.reduce(
        (n, t) => n + t.emails.filter((e) => e.direction === "inbound" && !e.read_at).length,
        0
      ),
    [threads]
  );

  const handleThreadRead = (threadId: string) => {
    const now = new Date().toISOString();
    setThreads((prev) =>
      prev.map((t) =>
        t.id === threadId
          ? { ...t, emails: t.emails.map((e) => (e.direction === "inbound" ? { ...e, read_at: e.read_at ?? now } : e)) }
          : t
      )
    );
  };

  // The calls and meetings logged for this lead, listed inside Notes (education only) in date order with the notes.
  const callAndMeetingEntries = useMemo(
    () =>
      !mergedIntoNotes
        ? []
        : loggedActivities
            .filter((a) => a.activity_type === "call" || a.activity_type === "meeting")
            .map((a) => ({
              id: `act-${a.id}`,
              at: a.created_at,
              node: (
                <ActivityCard
                  activity={a}
                  onDelete={handleDeleteActivity}
                  canDelete={isAdmin || a.user_id === currentUserId}
                />
              ),
            })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mergedIntoNotes, loggedActivities, isAdmin, currentUserId],
  );

  // Get action buttons based on active tab
  const getActionButtons = () => {
    switch (activeTab) {
      case "calls":
        return (
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => handleLogActivity("call")}>
              Log call
            </Button>
            <Button variant="outline" size="sm" asChild>
              <a href={`tel:`}>Make a phone call</a>
            </Button>
          </div>
        );
      case "notes":
        // Education: calls and meetings are logged from Notes (they have no tabs of their own).
        return mergedIntoNotes ? (
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" size="sm" onClick={() => handleLogActivity("call")}>
              Log call
            </Button>
            <Button variant="outline" size="sm" asChild>
              <a href={`tel:`}>Make a phone call</a>
            </Button>
            <Button variant="outline" size="sm" onClick={() => handleLogActivity("meeting")}>
              Log meeting
            </Button>
          </div>
        ) : null;
      case "emails":
        return (
          <div className="flex gap-2">
            {hasEmail && (
              <Button size="sm" onClick={() => { setReplyContext(null); setComposeOpen(true); }}>
                Compose email
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => handleLogActivity("email")}>
              Log past email
            </Button>
          </div>
        );
      case "meetings":
        return (
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => handleLogActivity("meeting")}>
              Log meeting
            </Button>
          </div>
        );
      default:
        return null;
    }
  };

  // Get empty state message
  const getEmptyMessage = () => {
    switch (activeTab) {
      case "calls":
        return "Call a contact from this record. Or log a call activity to keep track of your discussion and notes.";
      case "emails":
        return hasEmail
          ? "Compose an email to this lead, or log a past email to track your communication history."
          : "Log emails to keep track of your communication with this lead.";
      case "meetings":
        return "Schedule a meeting with a contact from this record. Or log a meeting activity to keep track of your meeting and notes.";
      case "notes":
        return mergedIntoNotes
          ? "No notes yet. Add a note, or log a call or meeting, to keep track of important information."
          : "No notes yet. Add a note to keep track of important information.";
      case "tasks":
        return "No tasks yet. Use the checklist panel to add tasks.";
      case "all":
        return "No activities yet. Log calls, emails, or meetings to track your interactions.";
      default:
        return "No activities yet.";
    }
  };

  const isEmailsTabLoading = activeTab === "emails" && (isLoading || (hasEmail && threadsLoading));
  const hasEmailContent = threads.length > 0 || loggedEmailActivities.length > 0;

  return (
    <div className="space-y-4">
      {/* Sub-tabs */}
      {!forcedTab && <div className="border-b">
        <div className="flex gap-1 -mb-px overflow-x-auto">
          {visibleTabs.map((tab) => (
            <button
              key={tab.id}
              onClick={() => setActiveTab(tab.id)}
              className={`px-3 py-2 text-sm font-medium border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 ${
                activeTab === tab.id
                  ? "border-foreground text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              {tab.label}
              {tab.id === "notes" && notes.length + callAndMeetingEntries.length > 0 && (
                <Badge variant="secondary" className="h-4 min-w-4 rounded-full px-1 text-[10px] leading-none">
                  {notes.length + callAndMeetingEntries.length}
                </Badge>
              )}
              {tab.id === "emails" && unreadEmailCount > 0 && (
                <Badge variant="destructive" className="h-4 min-w-4 rounded-full px-1 text-[10px] leading-none">
                  {unreadEmailCount > 9 ? "9+" : unreadEmailCount}
                </Badge>
              )}
            </button>
          ))}
        </div>
      </div>}

      {/* Action buttons */}
      {/* (Education lead detail: an empty Emails tab shows only its empty-state button, not a second Compose.) */}
      {(activeTab === "calls" || activeTab === "emails" || activeTab === "meetings" || (activeTab === "notes" && mergedIntoNotes))
        && !(forcedTab === "emails" && emailsEmpty && !hasEmailContent && !isEmailsTabLoading) && (
        <div className="flex justify-end">
          {getActionButtons()}
        </div>
      )}

      {/* Notes tab — full composer + cards (real names, relative time) */}
      {activeTab === "notes" && (
        <NotesTab
          ref={notesTabRef}
          leadId={leadId}
          notes={notes}
          onNotesChange={onNotesChange}
          teamMemberNames={teamMemberNames}
          teamMemberEmails={teamMemberEmails}
          currentUserId={currentUserId}
          canManageNotes={canManageNotes}
          extraEntries={callAndMeetingEntries}
        />
      )}

      {/* Documents tab — the full documents card (search, grouping, multi-file upload), same rights as the right-column card. */}
      {activeTab === "documents" && documentsEnabled && (
        <ApplicantDocumentsCard
          leadId={leadId}
          canManage={canEdit ?? isAdmin}
          currentUserId={currentUserId}
          isAdmin={isAdmin}
        />
      )}

      {/* Subscribed tab — the lead's outreach sequences (running, queue next, history) and the campaigns it was sent. */}
      {activeTab === "subscribed" && hasOutreach && (
        <LeadSubscriptionsTab
          leadId={leadId}
          isAdmin={isAdmin}
          currentUserId={currentUserId}
          leadFirstName={leadFirstName}
          leadLastName={leadLastName}
          leadEmail={leadEmail}
        />
      )}

      {/* Tasks tab — assignable Tasks (real `tasks` table) + the lightweight checklist below,
          in sync with the right-rail panel via shared state. */}
      {activeTab === "tasks" && (
        <div className="space-y-4">
          <Card className="shadow-none rounded-lg">
            <CardContent className="p-4">
              <p className="mb-2 text-[14px] font-medium leading-5 text-black/[.63]">
                Assigned tasks
              </p>
              <TaskList
                ref={taskListRef}
                fetchUrl={`/api/v1/leads/${leadId}/tasks`}
                currentUserId={currentUserId}
                context={{ leadId }}
                emptyLabel="No tasks assigned for this lead yet."
                projectBoardEnabled={projectBoardEnabled}
              />
            </CardContent>
          </Card>

          <ChecklistCard
            leadId={leadId}
            checklists={checklists}
            isAdmin={isAdmin}
            canEdit={canEdit}
            onChecklistsChange={onChecklistsChange}
          />
        </div>
      )}

      {/* Emails sub-tab — threads (top) + logged emails (below, "Past activity") */}
      {activeTab === "emails" && (
        <>
          {hasOutreach && !forcedTab && (
            <div className="mb-3">
              <LeadCadenceStrip
                leadId={leadId}
                isAdmin={isAdmin}
                currentUserId={currentUserId}
                leadFirstName={leadFirstName}
                leadLastName={leadLastName}
                leadEmail={leadEmail}
              />
            </div>
          )}
          {isEmailsTabLoading ? (
            <Card className="shadow-none rounded-lg py-0">
              <CardContent className="p-8 text-center">
                <p className="text-muted-foreground">Loading emails...</p>
              </CardContent>
            </Card>
          ) : !hasEmailContent && emailsEmpty ? (
            emailsEmpty({ canCompose: hasEmail, compose: () => { setReplyContext(null); setComposeOpen(true); }, logPast: () => handleLogActivity("email") })
          ) : !hasEmailContent ? (
            <Card className="shadow-none rounded-lg py-0">
              <CardContent className="p-8 text-center">
                <EnvelopeSimpleIcon className="h-8 w-8 text-muted-foreground mx-auto mb-2" />
                <p className="text-muted-foreground">{getEmptyMessage()}</p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-4">
              {/* Thread cards */}
              {threads.length > 0 && (
                <div className="space-y-2">
                  {threads.map((thread) => (
                    <EmailThreadCard
                      key={thread.id}
                      thread={thread}
                      currentUserId={currentUserId}
                      teamMemberEmails={teamMemberEmails}
                      ownConnectedInboxes={ownSenderAddresses}
                      onReply={handleReply}
                      onThreadRead={handleThreadRead}
                      leadId={leadId}
                    />
                  ))}
                </div>
              )}

              {/* Logged emails — "Past activity" subheader */}
              {loggedEmailActivities.length > 0 && (
                <div className="mt-2">
                  <SectionHeading className="mb-2">
                    Past activity
                  </SectionHeading>
                  <div className="space-y-2">
                    {loggedEmailActivities.map((activity) => (
                      <div key={`logged-${activity.id}`} className="relative">
                        <div className="absolute top-3 right-10 z-10">
                          <Badge variant="secondary" className="text-xs">📝 Logged</Badge>
                        </div>
                        <ActivityCard
                          activity={activity}
                          onDelete={handleDeleteActivity}
                          canDelete={isAdmin || activity.user_id === currentUserId}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </>
      )}

      {/* Education lead detail: the old "Subscribed" tab lives at the bottom of Emails. */}
      {forcedTab === "emails" && hasOutreach && (
        <div className="mt-6">
          <h3 className="mb-2 text-[14px] font-medium leading-5 text-black/[.63]">Sequences &amp; campaigns</h3>
          <LeadSubscriptionsTab
            leadId={leadId}
            isAdmin={isAdmin}
            currentUserId={currentUserId}
            leadFirstName={leadFirstName}
            leadLastName={leadLastName}
            leadEmail={leadEmail}
            plainHeaders
          />
        </div>
      )}

      {/* Activity list (calls, meetings only — "all" tab uses unified timeline below) */}
      {(activeTab === "calls" || activeTab === "meetings") && (
        <>
          {isLoading ? (
            <Card className="shadow-none rounded-lg py-0">
              <CardContent className="p-8 text-center">
                <p className="text-muted-foreground">Loading activities...</p>
              </CardContent>
            </Card>
          ) : filteredActivities.length === 0 ? (
            <Card className="shadow-none rounded-lg py-0">
              <CardContent className="p-8 text-center">
                <ClockIcon className="h-8 w-8 text-muted-foreground mx-auto mb-2" />
                <p className="text-muted-foreground">{getEmptyMessage()}</p>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-6">
              {Object.entries(groupedActivities).map(([dateLabel, activities]) => (
                <div key={dateLabel}>
                  <h3 className="text-sm font-medium text-muted-foreground mb-3">
                    {dateLabel}
                  </h3>
                  <div className="space-y-2">
                    {activities.map((activity) => (
                      <ActivityCard
                        key={activity.id}
                        activity={activity}
                        onDelete={handleDeleteActivity}
                        canDelete={isAdmin || activity.user_id === currentUserId}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {/* Unified timeline on "all" tab — system events + notes + calls/meetings + app notes */}
      {activeTab === "all" && isLoading && (
        <Card className="shadow-none rounded-lg py-0">
          <CardContent className="p-8 text-center">
            <p className="text-muted-foreground">Loading activities...</p>
          </CardContent>
        </Card>
      )}
      {activeTab === "all" && !isLoading && (() => {
            type UnifiedItem =
              | { kind: "system"; id: string; at: string; event: LeadActivity }
              | { kind: "note"; id: string; at: string; note: LeadNote }
              | { kind: "activity"; id: string; at: string; record: LeadActivityRecord }
              | { kind: "app_note"; id: string; at: string; content: string; institution: string | null; course: string | null; authorId: string | null }
              | { kind: "app_note_entry"; id: string; at: string; content: string; institution: string | null; course: string | null; documents: FeedDocument[]; authorId: string | null; applicationId: string }
              | { kind: "app_document"; id: string; at: string; item: DirectDocumentItem };

            // Audit events (skip note_added — replaced by actual note items below)
            const sysItems: UnifiedItem[] = systemActivities
              .filter((a) => a.action !== "lead.note_added")
              .map((a) => ({ kind: "system", id: a.id, at: a.created_at, event: a }));

            // Notes with full content
            const noteItems: UnifiedItem[] = notes.map((n) => ({
              kind: "note", id: `note-${n.id}`, at: n.created_at, note: n,
            }));

            // Call & meeting logs
            const activityItems: UnifiedItem[] = loggedActivities
              .filter((a) => a.activity_type === "call" || a.activity_type === "meeting")
              .map((a) => ({ kind: "activity", id: `act-${a.id}`, at: a.created_at, record: a }));

            // Application notes. Time + author come from the notes field's own
            // stamps (migration 219) — falling back to the application's create
            // time / creator for rows written before that. Using notes_updated_at
            // (not the row's updated_at) keeps an unrelated stage/field edit from
            // moving this entry in the timeline.
            const appNoteItems: UnifiedItem[] = appNotes.map((a) => ({
              kind: "app_note", id: `appnote-${a.id}`, at: a.notes_updated_at ?? a.created_at,
              content: a.notes, institution: a.university_name, course: applicationParts(a).course,
              authorId: a.notes_updated_by ?? a.created_by,
            }));

            // Notes added via an application's own Notes tab (application_notes) —
            // tagged with which application they belong to, per the client's ask
            // that an application update be traceable back to its application.
            const appNoteEntryItems: UnifiedItem[] = appNoteEntries.map((n) => ({
              kind: "app_note_entry", id: `appnote-entry-${n.id}`, at: n.created_at,
              content: n.content, institution: n.university_name, course: applicationParts(n).course,
              documents: n.documents, authorId: n.user_id, applicationId: n.application_id,
            }));

            // Files added straight to an application (not through a note).
            const appDocumentItems: UnifiedItem[] = appDirectDocs.map((d) => ({
              kind: "app_document", id: `appdoc-${d.id}`, at: d.at, item: d,
            }));

            const all: UnifiedItem[] = [...sysItems, ...noteItems, ...activityItems, ...appNoteItems, ...appNoteEntryItems, ...appDocumentItems]
              .sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());

            if (all.length === 0) return (
              <Card className="shadow-none rounded-lg py-0">
                <CardContent className="p-8 text-center">
                  <ClockIcon className="h-8 w-8 text-muted-foreground mx-auto mb-2" />
                  <p className="text-muted-foreground">{getEmptyMessage()}</p>
                </CardContent>
              </Card>
            );

            // Group by day
            const dayGroups: { dayKey: string; label: string; items: UnifiedItem[] }[] = [];
            const seen = new Map<string, number>();
            for (const item of all) {
              const d = new Date(item.at);
              const dayKey = `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
              const idx = seen.get(dayKey);
              if (idx !== undefined) {
                dayGroups[idx].items.push(item);
              } else {
                seen.set(dayKey, dayGroups.length);
                dayGroups.push({ dayKey, label: formatDayLabel(d), items: [item] });
              }
            }

            return (
              <div className="mt-6 pt-4 border-t">
                <h3 className="text-sm font-medium text-muted-foreground mb-4">System Activity</h3>
                {dayGroups.map((group, gi) => (
                  <div key={group.dayKey}>
                    <p className={`text-xs font-medium text-muted-foreground mb-2${gi > 0 ? " mt-4" : ""}`}>
                      {group.label}
                    </p>
                    {group.items.map((item, idx) => {
                      const isLast = idx === group.items.length - 1;
                      if (item.kind === "system") {
                        return (
                          <SystemActivityItem
                            key={item.id}
                            activity={item.event}
                            teamMemberEmails={teamMemberEmails}
                            teamMemberNames={teamMemberNames}
                            currentUserId={currentUserId}
                            leadId={leadId}
                            isLast={isLast}
                          />
                        );
                      }
                      if (item.kind === "note") {
                        const actor = resolveActorLabel(item.note.user_id, currentUserId, teamMemberNames, teamMemberEmails);
                        const plain = item.note.content.replace(/<[^>]+>/g, "").trim();
                        return (
                          <div key={item.id} className="flex gap-3">
                            <div className="flex flex-col items-center">
                              <div className="h-6 w-6 rounded-full border border-border bg-background flex items-center justify-center shrink-0">
                                <FileTextIcon className="h-3.5 w-3.5 text-muted-foreground" />
                              </div>
                              {!isLast && <div className="w-px bg-border flex-1 mt-1" />}
                            </div>
                            <div className="min-w-0 pb-3 flex-1">
                              <div className="flex items-center gap-2">
                                <p className="text-sm text-foreground">Note added</p>
                                {item.note.created_via === "ai_assistant" && <AiWrittenBadge />}
                              </div>
                              {plain && (
                                <p className="text-xs text-muted-foreground mt-0.5 whitespace-pre-wrap break-words">
                                  {plain}
                                </p>
                              )}
                              <p className="text-xs text-muted-foreground mt-0.5">
                                {[formatTimeOnly(item.note.created_at), actor].filter(Boolean).join(" · ")}
                              </p>
                            </div>
                          </div>
                        );
                      }
                      if (item.kind === "activity") {
                        const a = item.record;
                        const actor = resolveActorLabel(a.user_id, currentUserId, teamMemberNames, teamMemberEmails);
                        const Icon = a.activity_type === "call" ? PhoneIcon : CalendarIcon;
                        const meetingMode = a.metadata?.meeting_mode as string | undefined;
                        const meetingModeLabel = meetingMode === "online" ? "Online" : meetingMode === "in_person" ? "In Person" : null;
                        const label = a.activity_type === "call"
                          ? `Call${a.call_outcome ? ` · ${a.call_outcome.replace(/_/g, " ")}` : ""}${a.duration_minutes ? ` · ${a.duration_minutes}m` : ""}`
                          : `Meeting${meetingModeLabel ? ` (${meetingModeLabel})` : ""}${a.subject ? ` · ${a.subject}` : ""}`;
                        const notes = a.description?.replace(/<[^>]+>/g, "").trim();
                        return (
                          <div key={item.id} className="flex gap-3">
                            <div className="flex flex-col items-center">
                              <div className="h-6 w-6 rounded-full border border-border bg-background flex items-center justify-center shrink-0">
                                <Icon className="h-3.5 w-3.5 text-muted-foreground" />
                              </div>
                              {!isLast && <div className="w-px bg-border flex-1 mt-1" />}
                            </div>
                            <div className="min-w-0 pb-3 flex-1">
                              <p className="text-sm text-foreground">{label}</p>
                              {notes && (
                                <p className="text-xs text-muted-foreground mt-0.5 whitespace-pre-wrap break-words">
                                  {notes}
                                </p>
                              )}
                              <p className="text-xs text-muted-foreground mt-0.5">
                                {[formatTimeOnly(a.created_at), actor].filter(Boolean).join(" · ")}
                              </p>
                            </div>
                          </div>
                        );
                      }
                      if (item.kind === "app_note") {
                        return (
                          <div key={item.id} className="flex gap-3">
                            <div className="flex flex-col items-center">
                              <div className="h-6 w-6 rounded-full border border-border bg-background flex items-center justify-center shrink-0">
                                <FileTextIcon className="h-3.5 w-3.5 text-muted-foreground" />
                              </div>
                              {!isLast && <div className="w-px bg-border flex-1 mt-1" />}
                            </div>
                            <div className="min-w-0 pb-3 flex-1">
                              <AppFeedTitle label="Application note" university={item.institution} course={item.course} />
                              <p className="text-xs text-muted-foreground mt-0.5 whitespace-pre-wrap break-words">
                                {item.content}
                              </p>
                              <p className="text-xs text-muted-foreground mt-0.5">
                                {[
                                  formatTimeOnly(item.at),
                                  resolveActorLabel(item.authorId, currentUserId, teamMemberNames, teamMemberEmails),
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </p>
                            </div>
                          </div>
                        );
                      }
                      if (item.kind === "app_note_entry") {
                        return (
                          <div key={item.id} className="flex gap-3">
                            <div className="flex flex-col items-center">
                              <div className="h-6 w-6 rounded-full border border-border bg-background flex items-center justify-center shrink-0">
                                <FileTextIcon className="h-3.5 w-3.5 text-muted-foreground" />
                              </div>
                              {!isLast && <div className="w-px bg-border flex-1 mt-1" />}
                            </div>
                            <div className="min-w-0 pb-3 flex-1">
                              <AppFeedTitle label="Note added" university={item.institution} course={item.course} applicationId={item.applicationId} />
                              {!hideAutoAttachedText(item.content, item.documents) && (
                                <p className="text-xs text-muted-foreground mt-0.5 whitespace-pre-wrap break-words">
                                  {item.content}
                                </p>
                              )}
                              <AppFeedFiles documents={item.documents} />
                              <p className="text-xs text-muted-foreground mt-0.5">
                                {[
                                  formatTimeOnly(item.at),
                                  resolveActorLabel(item.authorId, currentUserId, teamMemberNames, teamMemberEmails),
                                ]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </p>
                            </div>
                          </div>
                        );
                      }
                      if (item.kind === "app_document") {
                        const d = item.item;
                        return (
                          <div key={item.id} className="flex gap-3">
                            <div className="flex flex-col items-center">
                              <div className="h-6 w-6 rounded-full border border-border bg-background flex items-center justify-center shrink-0">
                                <PaperclipIcon className="h-3.5 w-3.5 text-muted-foreground" />
                              </div>
                              {!isLast && <div className="w-px bg-border flex-1 mt-1" />}
                            </div>
                            <div className="min-w-0 pb-3 flex-1">
                              <AppFeedTitle label="Document added" university={d.university} course={d.course} applicationId={d.applicationId} />
                              <p className="text-xs text-muted-foreground mt-0.5 break-words">
                                <FeedFileLink documentId={d.id} label={d.line} />
                              </p>
                              <p className="text-xs text-muted-foreground mt-0.5">
                                {[formatTimeOnly(d.at), resolveActorLabel(d.authorId, currentUserId, teamMemberNames, teamMemberEmails)]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </p>
                            </div>
                          </div>
                        );
                      }
                      return null;
                    })}
                  </div>
                ))}
              </div>
            );
      })()}

      {/* Log Activity Modal */}
      <LogActivityModal
        open={modalOpen}
        onOpenChange={setModalOpen}
        leadId={leadId}
        activityType={modalType}
        onActivityLogged={handleActivityLogged}
      />

      {/* Compose email Dialog — tenants with the email feature (education + travel) */}
      {hasEmail && (
        <ComposeEmailDialog
          open={composeOpen}
          onOpenChange={handleComposeClose}
          defaultTo={leadEmail ?? ""}
          leadId={leadId}
          leadFirstName={leadFirstName}
          leadLastName={leadLastName}
          currentUserId={currentUserId}
          industryId={industryId}
          replyContext={replyContext ?? undefined}
          onSent={handleSent}
        />
      )}
      {confirmDialog}
    </div>
  );
});

// System activity item — monochrome timeline node
// "Note added · University of East London · BA Hons Hospitality" — the university links to the application (when
// there is one), and the course is the application's program name.
function AppFeedTitle({
  label, university, course, applicationId,
}: { label: string; university: string | null; course: string | null; applicationId?: string }) {
  return (
    <p className="text-sm text-foreground">
      {label}
      {university && (
        <>
          {" · "}
          {applicationId ? (
            <Link href={`/applications/${applicationId}`} className="hover:underline">{university}</Link>
          ) : (
            university
          )}
        </>
      )}
      {course && <>{" · "}{course}</>}
    </p>
  );
}

// A file's "name · type" that opens the file in a new tab. The server checks access and logs the download.
function FeedFileLink({ documentId, label }: { documentId: string; label: string }) {
  return (
    <button
      type="button"
      onClick={() => openFeedDocument(documentId)}
      title="Open file"
      className="min-w-0 truncate text-left hover:underline hover:text-foreground"
    >
      {label}
    </button>
  );
}

// Files attached to an application note: name · type, one per line; click to open.
function AppFeedFiles({ documents }: { documents: FeedDocument[] }) {
  if (documents.length === 0) return null;
  return (
    <ul className="mt-1 space-y-0.5" data-testid="app-feed-files">
      {documents.map((d) => (
        <li key={d.id} className="flex items-center gap-1.5 text-xs text-muted-foreground">
          <PaperclipIcon className="h-3 w-3 shrink-0" />
          <FeedFileLink documentId={d.id} label={feedDocumentLine(d)} />
        </li>
      ))}
    </ul>
  );
}

function SystemActivityItem({
  activity,
  teamMemberEmails,
  teamMemberNames,
  currentUserId,
  leadId,
  isLast,
}: {
  activity: LeadActivity;
  teamMemberEmails: Record<string, string>;
  teamMemberNames: Record<string, string>;
  currentUserId: string;
  leadId: string;
  isLast: boolean;
}) {
  const time = formatTimeOnly(activity.created_at);
  // Smart assignment writes as the tenant owner (audit user_id), but the audit row carries `via`: show the rule, not the owner.
  const actor =
    activity.changes?.via?.new === "smart_assignment"
      ? "Smart assignment"
      : resolveActorLabel(activity.user_id, currentUserId, teamMemberNames, teamMemberEmails);
  const description = getSystemActivityDescription(activity, teamMemberEmails, teamMemberNames);
  const isSubmission = activity.action === "lead.submission";
  const Icon = getSystemActivityIcon(activity);
  const subline = [time, actor].filter(Boolean).join(" · ");

  const [open, setOpen] = useState(false);
  const [submissionData, setSubmissionData] = useState<LeadSubmission | null>(null);
  const [submissionLoading, setSubmissionLoading] = useState(false);

  async function loadSubmission() {
    const submissionId = activity.changes?.submission_id?.new as string | null | undefined;
    if (!submissionId || submissionData || submissionLoading) return;
    setSubmissionLoading(true);
    try {
      const res = await fetch(`/api/v1/leads/${leadId}/submissions/${submissionId}`);
      if (res.ok) {
        const json = await res.json();
        setSubmissionData(json.data as LeadSubmission);
      }
    } catch {
      // non-fatal — collapse stays empty
    } finally {
      setSubmissionLoading(false);
    }
  }

  const nodeCircle = (
    <div className="h-6 w-6 rounded-full border border-border bg-background flex items-center justify-center shrink-0">
      <Icon className="h-3.5 w-3.5 text-muted-foreground" />
    </div>
  );

  if (isSubmission) {
    return (
      <Collapsible
        open={open}
        onOpenChange={(o) => {
          setOpen(o);
          if (o) loadSubmission();
        }}
      >
        <div className="flex gap-3">
          <div className="flex flex-col items-center">
            {nodeCircle}
            {!isLast && <div className="w-px bg-border flex-1 mt-1" />}
          </div>
          <div className="min-w-0 pb-3 flex-1">
            <CollapsibleTrigger className="flex items-center gap-1 text-sm text-foreground hover:underline underline-offset-2 cursor-pointer text-left">
              <span className="min-w-0">{description}</span>
              <CaretDownIcon
                className={`h-3 w-3 text-muted-foreground transition-transform duration-150 shrink-0 ${open ? "rotate-180" : ""}`}
              />
            </CollapsibleTrigger>
            {subline && <p className="text-xs text-muted-foreground mt-0.5">{subline}</p>}
            <CollapsibleContent className="pt-2">
              {submissionLoading ? (
                <p className="text-xs text-muted-foreground">Loading…</p>
              ) : submissionData ? (
                <SubmissionDetail submission={submissionData} />
              ) : (
                <p className="text-xs text-muted-foreground">No submission data available.</p>
              )}
            </CollapsibleContent>
          </div>
        </div>
      </Collapsible>
    );
  }

  return (
    <div className="flex gap-3">
      <div className="flex flex-col items-center">
        {nodeCircle}
        {!isLast && <div className="w-px bg-border flex-1 mt-1" />}
      </div>
      <div className="min-w-0 pb-3 flex-1">
        <p className="text-sm text-foreground">{description}</p>
        {subline && <p className="text-xs text-muted-foreground mt-0.5">{subline}</p>}
      </div>
    </div>
  );
}

function SubmissionDetail({ submission }: { submission: LeadSubmission }) {
  const customFields = submission.custom_fields as Record<string, unknown>;
  const fileUrls = submission.file_urls as Record<string, unknown>;
  const hasCustomFields = Object.keys(customFields).length > 0;
  const hasFiles = Object.keys(fileUrls).length > 0;

  const SOURCE_LABELS: Record<string, string> = {
    public_form: "Public form",
    public_api: "Public API",
    integration: "Integration",
    manual: "Manual",
  };
  const sourceLabel = SOURCE_LABELS[submission.created_via];

  const rawPayload = submission.raw_payload as Record<string, unknown> | null | undefined;
  const asString = (val: unknown): string | undefined =>
    typeof val === "string" && val.trim() !== "" ? val : undefined;

  const sourceRows: { label: string; value: string }[] = [
    { label: "Lead Source", value: humanizeIntakeValue(submission.intake_source) },
    { label: "Channel", value: humanizeIntakeValue(submission.intake_medium) },
    { label: "Source Page / Account", value: asString(rawPayload?.intake_account) ?? "" },
    { label: "Campaign", value: submission.intake_campaign ?? "" },
    { label: "Ref Code", value: asString(rawPayload?.ref_code) ?? "" },
  ].filter((row) => row.value !== "");
  const hasSourceRows = sourceRows.length > 0;

  return (
    <div className="space-y-2 text-xs">
      <div className="flex items-center gap-2">
        {sourceLabel && (
          <Badge variant="secondary" className="text-xs">
            {sourceLabel}
          </Badge>
        )}
        {submission.matched_existing && (
          <Badge variant="outline" className="text-xs text-amber-600 border-amber-300">
            Repeat
          </Badge>
        )}
      </div>

      {hasSourceRows && (
        <div className="space-y-1 mt-1">
          {sourceRows.map((row) => (
            <div key={row.label} className="flex gap-2 text-muted-foreground">
              <span className="capitalize shrink-0">{row.label}:</span>
              <span className="text-foreground truncate">{row.value}</span>
            </div>
          ))}
        </div>
      )}

      {hasCustomFields && (
        <div className="space-y-1 mt-1">
          {Object.entries(customFields).map(([key, val]) => (
            <div key={key} className="flex gap-2 text-muted-foreground">
              <span className="capitalize shrink-0">
                {key.replace(/_/g, " ")}:
              </span>
              <span className="text-foreground truncate">
                {Array.isArray(val) ? val.join(", ") : String(val ?? "—")}
              </span>
            </div>
          ))}
        </div>
      )}

      {hasFiles && (
        <div className="space-y-1 mt-1">
          <span className="text-muted-foreground">Files:</span>
          {Object.keys(fileUrls).map((key) => (
            <div key={key} className="flex items-center gap-1 text-foreground">
              <FileTextIcon className="h-3 w-3 shrink-0" />
              <span className="truncate">{key}</span>
            </div>
          ))}
        </div>
      )}

      {!hasCustomFields && !hasFiles && !hasSourceRows && (
        <p className="text-muted-foreground">No field data recorded.</p>
      )}
    </div>
  );
}

function getSystemActivityIcon(activity: LeadActivity): Icon {
  const changes = activity.changes || {};

  if (activity.action === "lead.submission") {
    const isFirst = (changes as Record<string, { new?: unknown }>).is_first?.new === true;
    return isFirst ? UserPlusIcon : FileTextIcon;
  }
  if (activity.action === "lead.merged") return GitMergeIcon;
  if (activity.action === "lead.note_added") return FileTextIcon;
  if (activity.action === "lead.note_edited") return PencilSimpleIcon;
  if (activity.action === "lead.branch_revoked") return UserMinusIcon;
  if (activity.action === "lead.branch_shared" || activity.action === "lead.branch_assigned") return UsersIcon;

  const ch = changes as Record<string, { old?: unknown; new?: unknown }>;
  if (ch.list) {
    const reason = ch.archive_reason?.new as string | null;
    if (reason) return ArchiveIcon;
    const to = ch.list.new as string | null;
    if (to?.toLowerCase() === "qualified") return CheckCircleIcon;
    return ArrowRightIcon;
  }
  if (ch.assigned_to) return UsersIcon;
  if (activity.action === "lead.updated") return PencilSimpleIcon;
  return CheckIcon;
}

function resolveActorLabel(
  userId: string | null | undefined,
  currentUserId: string,
  teamMemberNames: Record<string, string>,
  teamMemberEmails: Record<string, string>
): string | null {
  if (!userId) return null;
  if (userId === currentUserId) return "you";
  return teamMemberNames[userId] || teamMemberEmails[userId] || null;
}

function formatTimeOnly(dateString: string): string {
  return new Date(dateString).toLocaleString("en-US", {
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatDayLabel(date: Date): string {
  const now = new Date();
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const yesterdayStart = new Date(todayStart);
  yesterdayStart.setDate(yesterdayStart.getDate() - 1);
  const dateStart = new Date(date.getFullYear(), date.getMonth(), date.getDate());

  if (dateStart.getTime() === todayStart.getTime()) return "Today";
  if (dateStart.getTime() === yesterdayStart.getTime()) return "Yesterday";

  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(date.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  });
}

function groupByDay(
  activities: LeadActivity[]
): { dayKey: string; label: string; items: LeadActivity[] }[] {
  const groups: { dayKey: string; label: string; items: LeadActivity[] }[] = [];
  const seen = new Map<string, number>();

  for (const activity of activities) {
    const date = new Date(activity.created_at);
    const dayKey = `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
    const existing = seen.get(dayKey);
    if (existing !== undefined) {
      groups[existing].items.push(activity);
    } else {
      seen.set(dayKey, groups.length);
      groups.push({ dayKey, label: formatDayLabel(date), items: [activity] });
    }
  }

  return groups;
}

export function getSystemActivityDescription(
  activity: LeadActivity,
  teamMemberEmails: Record<string, string>,
  teamMemberNames: Record<string, string> = {}
): string {
  const changes = activity.changes || {};
  const nameOf = (id: unknown): string | null =>
    id ? teamMemberNames[String(id)] || teamMemberEmails[String(id)] || null : null;

  // Submission (dedup-aware)
  if (activity.action === "lead.submission") {
    return describeSubmission(changes);
  }

  if (activity.action === "lead.merged") {
    return "Duplicate record merged";
  }

  if (activity.action === "lead.note_added") {
    return "Added a note";
  }

  if (activity.action === "lead.note_edited") {
    return "Note edited";
  }

  // The audit row stores the collaborator's user id; resolve it so the line says who. If the id can't be
  // resolved (account gone, not in the team list) the line stays as it was.
  if (activity.action === "lead.collaborator_added") {
    const name = nameOf(changes.collaborator?.new);
    return name ? `Collaborator added: ${name}` : "Collaborator added";
  }

  if (activity.action === "lead.collaborator_removed") {
    const name = nameOf(changes.collaborator?.old);
    return name ? `Collaborator removed: ${name}` : "Collaborator removed";
  }

  if (activity.action === "lead.branch_shared") {
    const branch = changes.branch?.new as string | null;
    const name = nameOf(changes.assigned_to?.new);
    return `Shared to ${branch || "a branch"}${name ? ` · assigned to ${name}` : ""}`;
  }

  if (activity.action === "lead.branch_revoked") {
    const branch = changes.branch?.old as string | null;
    return `Removed from ${branch || "a branch"}`;
  }

  if (activity.action === "lead.branch_assigned") {
    const branch = changes.branch?.new as string | null;
    const name = nameOf(changes.assigned_to?.new);
    return name
      ? `Assigned ${name} in ${branch || "a branch"}`
      : `Unassigned in ${branch || "a branch"}`;
  }

  if (changes.list) {
    const from = changes.list.old as string | null;
    const to = changes.list.new as string | null;
    const reason = changes.archive_reason?.new as string | null;
    if (reason) return `Archived · ${reason}`;
    // Who the lead is assigned to (client request): a reassignment in the same move wins; otherwise the
    // holder recorded at move time. Rows from before that was recorded simply have neither — show nothing.
    const reassigned = nameOf(changes.assigned_to?.new);
    const holder = nameOf(changes.holder?.new);
    const who = reassigned ? ` · assigned to ${reassigned}` : holder ? ` · with ${holder}` : "";
    return (from ? `Moved from "${from}" to "${to}"` : `Added to "${to}"`) + who;
  }

  if (changes.status || changes.stage_id) {
    const newStatus = changes.status?.new || changes.stage_id?.new;
    return `Stage changed to "${newStatus}"`;
  }

  if (changes.assigned_to) {
    const newAssignee = changes.assigned_to.new;
    if (newAssignee) {
      return `Assigned to ${nameOf(newAssignee) || "a team member"}`;
    }
    return "Unassigned";
  }

  // Generic lead.updated: build "Updated name, destinations, …" from the changed fields
  if (activity.action === "lead.updated" && Object.keys(changes).length > 0) {
    const labels = changedFieldLabels(changes);
    if (labels.length > 0) return `Updated ${labels.join(", ")}`;
  }

  if (activity.action === "application.reordered") return "Reordered Application";

  // Humanized fallback — never render a raw dotted action string
  const actionParts = activity.action.split(".");
  const readable = (actionParts.length > 1 ? actionParts.slice(1).join(" ") : actionParts[0]).replace(/_/g, " ");
  return readable.charAt(0).toUpperCase() + readable.slice(1);
}
