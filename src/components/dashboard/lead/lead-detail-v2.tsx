"use client";

import { useState, useCallback, useEffect, useMemo, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useLeadBackDestination } from "@/hooks/use-lead-back-destination";
import { CircleNotchIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import { parseBasicInfoMissing } from "@/lib/leads/gate-error";
import { ApplicationsGateDialog } from "@/components/dashboard/leads/applications-gate-dialog";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { Lead, LeadList, LeadNote, LeadChecklist, PipelineStage, Tenant, TenantEntity, Industry } from "@/types/database";
import type { LeadActivity } from "@/lib/supabase/queries";
import type { LeadSubmissionSnapshot } from "@/lib/leads/submission-history";
import { ConvertLeadDialog } from "@/industries/it-agency/features/crm-contacts/components/convert-lead-dialog";
import { validateLeadIdentity } from "@/lib/leads/lead-validation";
import { resolveEntitlements } from "@/lib/api/entitlements";
import { useEduTaxonomy } from "@/hooks/use-edu-taxonomy";
import { DestinationsMultiSelect } from "@/components/dashboard/destinations-multi-select";

import { ContactCard } from "./contact-card";
import { KeyInfoSection, StudyInterestPanel } from "./key-info-section";
import { EditSessionProvider, createEditRegistry } from "./edit-session";
import { LeadTabs, type LeadTabsRef } from "./lead-tabs";
import { useLeadMoves } from "./use-lead-moves";
import { ManagementPanel } from "./management-panel";
import { ProspectQualificationDialog } from "@/components/dashboard/leads/prospect-qualification-dialog";
import { canBypassProspectQualification } from "@/lib/leads/prospect-qualification";
import { canEditLeadWorkingData } from "@/lib/leads/lead-edit-scope";
import { ApplicationsCard } from "@/industries/education-consultancy/features/application-tracking/components/applications-card";
import { ClassesCard } from "@/industries/education-consultancy/features/classes/components/classes-card";
import { ConsentCard } from "@/industries/education-consultancy/features/application-tracking/components/consent-card";
import { InvestorProfileCard } from "@/industries/real-estate/features/investors/components/investor-profile-card";
import { CommitmentsPanel } from "@/industries/real-estate/features/investors/components/commitments-panel";
import { InvestorCommsCard } from "@/industries/real-estate/features/investors/components/investor-comms-card";
import { CheckInHistoryCard } from "@/industries/_shared/features/check-in/check-in-history-card";
import { ApplicantDocumentsCard } from "@/industries/education-consultancy/features/applicant-documents/documents-card";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { getLeadCity, getLeadNationality } from "@/lib/leads/lead-location";
import { consentProfileKey } from "@/lib/consent/readiness";
import { isOwnerOrAdmin } from "@/lib/roles";
import { useConfirm } from "@/components/ui/confirm-dialog";

interface TeamMember {
  id: string;
  user_id: string;
  role: string;
  email: string;
  name?: string | null;
  position_name?: string | null;
}

interface LeadDetailV2Props {
  lead: Lead;
  memberNames?: Record<string, string>;
  notes: LeadNote[];
  checklists: LeadChecklist[];
  activities: LeadActivity[];
  submissionHistory?: LeadSubmissionSnapshot[];
  stages: PipelineStage[];
  tenant: Tenant;
  role: string;
  userId: string;
  entity?: TenantEntity | null;
  industry?: Industry | null;
  userBranchId?: string | null;
  leadScope?: "all" | "own" | "team";
  /** Owner/admin + branch managers skip the Prospects academic-qualification dialog. */
  bypassQualification?: boolean;
  canAssign?: boolean;
  canEditLeads?: boolean;
  /** Pre-filtered assignable members for the Assigned-To dropdown (full roster kept for display). */
  assignableMembers?: TeamMember[];
  /** Admin/branch-manager (education): Assigned-To options scoped to the lead's CURRENT stage team.
   *  Non-null overrides assignableMembers; null falls back to assignableMembers unchanged. */
  stageScopedAssignees?: { user_id: string; email: string; name?: string | null }[] | null;
  /** Next-position members shown in the "Send to next" assignment picker. Empty = picker hidden. */
  nextPositionMembers?: TeamMember[];
  /** Who "Revert" would hand the lead back to (null = current holder is the lead's origin). */
  revertTargetUserId?: string | null;
  revertTargetName?: string | null;
  /** Revert assignee options: the previous holder's same-position peers in their branch. */
  revertTargetMembers?: { user_id: string; email: string; name?: string | null }[];
  /** Admin/branch-manager (education): renders StageMoveSelector instead of the linear ListStepper. */
  canMoveWithoutChain?: boolean;
  /** Per-stage assignee candidates for StageMoveSelector, keyed by list id. */
  stageAssigneeMap?: Record<string, { user_id: string; email: string; name?: string | null }[]>;
  canManageApplications?: boolean;
  /** Add/reorder access for the applications PANEL (branch/assignee-aware). Falls back to canManageApplications. */
  canManageApplicationPanel?: boolean;
  canEnroll?: boolean;
  leadLists?: LeadList[];
  activeLeadLists?: LeadList[];
  classesActive?: boolean;
  applicationsActive?: boolean;
  checkInActive?: boolean;
  documentsActive?: boolean;
  consentEnabled?: boolean;
  consentSigned?: boolean;
  /** Gates whether a project-linked task's chip links to the cockpit — resolved server-side via getFeatureAccess, never re-derived here. */
  projectBoardEnabled?: boolean;
}

interface LeadDraft {
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  city: string;
  country: string;
  nationality: string;
  preferred_contact_method: string;
  // it_agency only
  salutation: string;
  company_name: string;
  company_email: string;
  designation: string;
  prospect_industry: string;
}

interface EditErrors {
  email?: string;
  phone?: string;
  general?: string;
}

function makeDraft(lead: Lead): LeadDraft {
  return {
    first_name: lead.first_name || "",
    last_name: lead.last_name || "",
    email: lead.email || "",
    phone: lead.phone || "",
    city: getLeadCity(lead) || "",
    country: lead.country || "",
    nationality: getLeadNationality(lead) || "",
    preferred_contact_method: lead.preferred_contact_method || "",
    salutation: lead.salutation || "",
    company_name: lead.company_name || "",
    company_email: lead.company_email || "",
    designation: lead.designation || "",
    prospect_industry: lead.prospect_industry || "",
  };
}

export function LeadDetailV2({
  lead,
  memberNames = {},
  notes: initialNotes,
  checklists: initialChecklists,
  activities,
  submissionHistory,
  stages,
  tenant,
  role,
  userId,
  entity,
  industry,
  userBranchId,
  leadScope,
  bypassQualification = false,
  canAssign = false,
  canEditLeads = false,
  assignableMembers,
  stageScopedAssignees = null,
  nextPositionMembers,
  revertTargetUserId = null,
  revertTargetName = null,
  revertTargetMembers = [],
  canMoveWithoutChain = false,
  stageAssigneeMap = {},
  canManageApplications,
  canManageApplicationPanel,
  canEnroll,
  leadLists,
  activeLeadLists,
  classesActive,
  applicationsActive,
  checkInActive,
  documentsActive,
  consentEnabled = false,
  consentSigned = false,
  projectBoardEnabled,
}: LeadDetailV2Props) {
  const { confirm, confirmDialog } = useConfirm();
  const router = useRouter();
  const searchParams = useSearchParams();
  const backDestination = useLeadBackDestination();
  const notesTabRef = useRef<LeadTabsRef>(null);
  const { destinations: destOptions, fieldsOfStudy, studyLevels } = useEduTaxonomy();

  const [notes, setNotes] = useState(initialNotes);
  const [checklists, setChecklists] = useState(initialChecklists);
  const [customFields, setCustomFields] = useState<Record<string, unknown>>(lead.custom_fields || {});
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const [_status, setStatus] = useState(lead.status);
  const [stageId, setStageId] = useState(lead.stage_id);
  const [assignedTo, setAssignedTo] = useState(lead.assigned_to || "");
  const [teamMembers, setTeamMembers] = useState<TeamMember[]>([]);
  const [deleting, setDeleting] = useState(false);
  const [activeTab, setActiveTab] = useState("activity");
  const [convertDialogOpen, setConvertDialogOpen] = useState(false);
  const [convertedContactName, setConvertedContactName] = useState<string | null>(null);
  const [consentSignedState, setConsentSignedState] = useState(consentSigned);
  useEffect(() => { setConsentSignedState(consentSigned); }, [consentSigned]);

  // Qualify dialog state (education_consultancy only)
  const [qualifyOpen, setQualifyOpen] = useState(false);
  const [qualifyDests, setQualifyDests] = useState<string[]>([]);
  const [qualifyField, setQualifyField] = useState("");
  const [qualifyDegree, setQualifyDegree] = useState("");
  const [qualifyNote, setQualifyNote] = useState("");
  const [qualifying, setQualifying] = useState(false);

  // Edit mode state
  const [currentLead, setCurrentLead] = useState(lead);
  const [isEditing, setIsEditing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  // Sections (Study Interest, Lead Source, ...) register here so the one Save can collect
  // everything they changed and send it in a single request.
  const [editRegistry] = useState(createEditRegistry);
  const editSession = useMemo(
    () => ({ isEditing, register: editRegistry.register }),
    [isEditing, editRegistry]
  );
  const [draft, setDraft] = useState<LeadDraft>(() => makeDraft(lead));
  const [editErrors, setEditErrors] = useState<EditErrors>({});

  const isItAgency = tenant.industry_id === "it_agency";
  // Offerings-industry tenants (real_estate, home_moving): the lead IS an
  // investor (rides the leads spine). Adds investor profile + commitments
  // blocks in the right sidebar. Gated on feature access, not a hardcoded
  // industry list — other industries unaffected.
  const isRealEstate = getFeatureAccess(tenant.industry_id, FEATURES.OFFERINGS);

  const isAdmin = isOwnerOrAdmin(role);
  // Position-derived edit capability: admins always, plus members whose position grants
  // canEditLeads. Gates the same lead working-data controls (stage, tasks) that isAdmin did.
  const canEdit = isAdmin || canEditLeads;
  // Note-editing gate: owner/admin, branch-manager, or the lead's own-scope assignee.
  // Author-of-the-note is a separate, per-note check made in NoteCard itself.
  const canManageNotes = canEditLeadWorkingData({ isAdmin, leadScope, isOwnScopeEditor: userId === currentLead.assigned_to });
  const maxBranches = resolveEntitlements({
    plan: tenant.plan,
    entitlement_overrides: tenant.entitlement_overrides,
  }).maxBranches;
  const currentStage = stages.find((s) => s.id === stageId);

  // Create email lookup map for activity display
  const teamMemberEmails = teamMembers.reduce<Record<string, string>>(
    (acc, member) => {
      acc[member.user_id] = member.email;
      return acc;
    },
    {}
  );

  // Seed with the server-resolved full roster (works for non-admins, who can't
  // call /api/v1/team), then overlay any client-fetched names.
  const teamMemberNames = teamMembers.reduce<Record<string, string>>(
    (acc, member) => {
      if (member.name) acc[member.user_id] = member.name;
      return acc;
    },
    { ...memberNames }
  );

  // Fetch team members for assignment
  const fetchTeamMembers = useCallback(async () => {
    try {
      const res = await fetch("/api/v1/team");
      if (res.ok) {
        const json = await res.json();
        setTeamMembers(json.data || []);
      }
    } catch {
      // silently fail
    }
  }, []);

  useEffect(() => {
    if (isAdmin || canAssign) {
      fetchTeamMembers();
    }
  }, [isAdmin, canAssign, fetchTeamMembers]);

  // Academic/test field edit gate (§ Prospect-qualification brief): admin OR the lead's
  // assignee OR a lead collaborator may edit. Assignee is known synchronously; collaborator
  // status needs a fetch.
  const [isCollaboratorUser, setIsCollaboratorUser] = useState(false);
  const fetchCollaboratorStatus = useCallback(async () => {
    try {
      const res = await fetch(`/api/v1/leads/${currentLead.id}/collaborators`);
      if (res.ok) {
        const json = await res.json();
        const collabs = (json.data?.collaborators ?? []) as { user_id: string }[];
        setIsCollaboratorUser(collabs.some((c) => c.user_id === userId));
      }
    } catch {
      // silently fail — falls back to isAdmin/isAssignee
    }
  }, [currentLead.id, userId]);

  useEffect(() => {
    fetchCollaboratorStatus();
  }, [fetchCollaboratorStatus]);

  const isAssignee = userId === currentLead.assigned_to;
  const isEditor = isAdmin || isAssignee || isCollaboratorUser;
  const collaboratorOnlyEdit = isCollaboratorUser && !isAdmin && !isAssignee;

  const {
    leaving, gateMissing, setGateMissing, pendingProspectMove, setPendingProspectMove, pendingAssignGate, setPendingAssignGate,
    precheckApplications, performListMove, requestListChange, handleAssignmentChange, confirmAssignQualification,
  } = useLeadMoves({
    lead, currentLead, setCurrentLead, stageId, setStageId, setAssignedTo, userId, industryId: tenant.industry_id, bypassQualification, leadLists,
  });

  useEffect(() => {
    if (!lead.converted_contact_id || !isItAgency) return;
    fetch(`/api/v1/contacts/${lead.converted_contact_id}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (json?.data) {
          const c = json.data as { first_name?: string; last_name?: string };
          setConvertedContactName(`${c.first_name ?? ""} ${c.last_name ?? ""}`.trim() || "Contact");
        }
      })
      .catch(() => {});
  }, [lead.converted_contact_id, isItAgency]);

  // Opening a lead clears its notifications (e.g. "New lead"), like reading a
  // message thread clears its unread count. The sidebar/bell badges pick up the
  // change on their next poll.
  useEffect(() => {
    fetch("/api/v1/notifications/read-by-link", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ link: `/leads/${lead.id}` }),
    }).catch(() => {});
  }, [lead.id]);

  // Auto-open edit mode when ?edit=1 is present, then strip the param
  useEffect(() => {
    if (searchParams.get("edit") === "1") {
      handleEdit();
      const url = new URL(window.location.href);
      url.searchParams.delete("edit");
      router.replace(url.pathname + url.search);
    }
  // Run once on mount only
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const startEditing = () => {
    setDraft(makeDraft(currentLead));
    setEditErrors({});
    setIsEditing(true);
  };

  const cancelEditing = () => {
    setIsEditing(false);
    setEditErrors({});
  };

  // The page's single Edit button. Education tenants edit everything in the Student Details
  // pop-up; every other industry uses the inline edit mode (contact fields + Lead Source).
  const handleEdit = () => {
    if (notesTabRef.current?.openStudentDetails()) return;
    startEditing();
  };

  const updateDraft = (field: keyof LeadDraft, value: string) => {
    setDraft((prev) => ({ ...prev, [field]: value }));
    setEditErrors((prev) => {
      if (field === "email" || field === "phone") {
        const next = { ...prev };
        delete next[field];
        return next;
      }
      return prev;
    });
  };

  const validateDraft = (): boolean => {
    const errors: EditErrors = validateLeadIdentity({
      email: draft.email,
      firstName: draft.first_name,
      phone: draft.phone,
      industryId: tenant.industry_id,
    });
    setEditErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSave = async () => {
    if (!validateDraft()) return;

    // Build diff — only send changed fields
    const original = makeDraft(currentLead);
    const changedFields: Record<string, string | null> = {};
    for (const key of Object.keys(draft) as Array<keyof LeadDraft>) {
      const draftVal = draft[key] || null;
      const origVal = original[key] || null;
      if (draftVal !== origVal) {
        changedFields[key] = draftVal;
      }
    }

    // Fold in whatever the other sections (Study Interest, Lead Source, ...) changed, so the
    // whole page saves in one request — and one all-or-nothing outcome.
    const body: Record<string, unknown> = { ...changedFields, ...editRegistry.collectPatch() };

    if (Object.keys(body).length === 0) {
      setIsEditing(false);
      return;
    }

    setIsSaving(true);
    try {
      const res = await fetch(`/api/v1/leads/${currentLead.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const json = await res.json().catch(() => ({}));
        const msg = json?.error?.message || "Failed to save changes";
        toast.error(msg);
        return;
      }
      const json = await res.json();
      setCurrentLead(json.data as Lead);
      setIsEditing(false);
      toast.success("Lead updated");
    } catch {
      toast.error("Couldn't save changes. Try again.");
    } finally {
      setIsSaving(false);
    }
  };

  // Handlers
  const handleNoteClick = () => {
    // Notes now live in the Activity tab's Notes sub-tab; switch there, then
    // focusComposer routes through LeadTabs → ActivitiesPanel.openNotes(true).
    setActiveTab("activity");
    setTimeout(() => {
      notesTabRef.current?.focusComposer();
    }, 100);
  };

  const handleTaskClick = () => {
    // Tasks live in the Activity tab's Tasks sub-tab; switch there, then
    // focusTaskComposer routes through LeadTabs → ActivitiesPanel.openTasks(true).
    setActiveTab("activity");
    setTimeout(() => {
      notesTabRef.current?.focusTaskComposer();
    }, 100);
  };

  const handleStageChange = async (newStageId: string) => {
    const newStage = stages.find((s) => s.id === newStageId);
    if (!newStage) return;

    setStageId(newStageId);
    setStatus(newStage.slug);

    // When the chosen stage belongs to a different pipeline than the lead's current
    // pipeline_id (data-drift fallback in KeyInfoSection), send pipeline_id too so the
    // PATCH validates against — and re-syncs to — the correct pipeline.
    const body: Record<string, unknown> =
      newStage.pipeline_id && newStage.pipeline_id !== lead.pipeline_id
        ? { stage_id: newStageId, pipeline_id: newStage.pipeline_id }
        : { stage_id: newStageId };

    try {
      const res = await fetch(`/api/v1/leads/${lead.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error("Couldn't update stage. Try again.");
      toast.success("Stage updated");
    } catch {
      toast.error("Couldn't update stage. Try again.");
      setStageId(lead.stage_id);
      setStatus(lead.status);
    }
  };

  const handleDeleteLead = async () => {
    if (!(await confirm({ title: "Delete this lead?", description: "This cannot be undone.", confirmLabel: "Delete" }))) return;
    setDeleting(true);

    try {
      const res = await fetch(`/api/v1/leads/${lead.id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Couldn't delete lead. Try again.");
      toast.success("Lead deleted");
      router.push("/leads");
      router.refresh();
    } catch {
      toast.error("Couldn't delete lead. Try again.");
      setDeleting(false);
    }
  };

  const openQualifyDialog = () => {
    const leadWithEdu = currentLead as {
      destinations?: string[] | null;
      field_of_study?: string | null;
      degree_level?: string | null;
    };
    setQualifyDests(leadWithEdu.destinations ?? []);
    setQualifyField(leadWithEdu.field_of_study ?? "");
    setQualifyDegree(leadWithEdu.degree_level ?? "");
    setQualifyNote("");
    setQualifyOpen(true);
  };

  const handleQualifySubmit = async () => {
    const qualifiedList = leadLists?.find((l) => l.slug === "qualified");
    if (!qualifiedList) {
      toast.error("Qualified list not found");
      return;
    }
    setQualifying(true);
    try {
      const res = await fetch(`/api/v1/leads/${currentLead.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          list_id: qualifiedList.id,
          destinations: qualifyDests,
          field_of_study: qualifyField || null,
          degree_level: qualifyDegree || null,
        }),
      });
      if (!res.ok) throw new Error("Couldn't qualify lead. Try again.");
      const json = await res.json();
      setCurrentLead(json.data as Lead);

      // Insert note if provided
      if (qualifyNote.trim()) {
        const noteRes = await fetch(`/api/v1/leads/${currentLead.id}/notes`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: qualifyNote.trim() }),
        });
        if (!noteRes.ok) {
          const noteJson = await noteRes.json().catch(() => null);
          toast.error(noteJson?.error?.message || "Couldn't add note. Try again.");
        }
      }

      toast.success(`Moved to ${qualifiedList.name}`);
      setQualifyOpen(false);
    } catch {
      toast.error("Couldn't qualify lead. Try again.");
    } finally {
      setQualifying(false);
    }
  };

  const handleNotesChange = (newNotes: LeadNote[]) => {
    setNotes(newNotes);
  };

  const handleChecklistsChange = (newChecklists: LeadChecklist[]) => {
    setChecklists(newChecklists);
  };

  const handleCustomFieldsChange = (newFields: Record<string, unknown>) => {
    setCustomFields(newFields);
  };

  if (leaving) {
    return (
      <div className="flex items-center justify-center py-32">
        <CircleNotchIcon className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  return (
    <EditSessionProvider value={editSession}>
    <div className="space-y-6">
      {/* Page-level actions: Edit is the single button at the top of ContactCard (it turns on
          edit mode for every section); Convert/Delete live in its Action dropdown. */}

      {/* 3-Column Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-[280px_1fr] xl:grid-cols-[280px_1fr_320px] gap-6">
        {/* Left Sidebar — scrolls with the page until its own content ends, then
            sticks in place while the taller center column keeps scrolling.
            self-start is required alongside sticky: without it, CSS Grid's
            default item-stretch makes this div's own box already span the full
            row height, leaving sticky nothing to do. With self-start, the box
            shrinks to its natural (short) content height, but the grid AREA
            still spans the full row (grid track sizing is unaffected by
            align-self) — that extra area is what sticky uses to hold this
            div near the top while the row scrolls past underneath it.
            max-h + overflow-y-auto is the safety net for when this sidebar's
            OWN content (e.g. Study Interest/Lead Source/Details all expanded)
            is taller than the viewport itself: once stuck at the top, sticky
            alone can't reveal anything below the fold since the page's scroll
            now only moves the center column — this lets you scroll inside the
            sidebar itself to reach the rest. */}
        <div className="space-y-4 lg:sticky lg:top-4 lg:self-start lg:max-h-[calc(100vh-2rem)] lg:overflow-y-auto scroll-shadows no-scrollbar">
          {/* Contact Card */}
          <ContactCard
            lead={currentLead}
            currentStage={currentStage}
            onNoteClick={handleNoteClick}
            onTaskClick={handleTaskClick}
            isEditing={isEditing}
            draft={draft}
            editErrors={editErrors}
            onDraftChange={updateDraft}
            industryId={tenant.industry_id}
            restrictContactFields={collaboratorOnlyEdit}
            onTagChange={(tags) => setCurrentLead((prev) => ({ ...prev, tags } as Lead))}
            detailsSlot={
              // Study Interest: education_consultancy only, skipped for Other-tagged
              // walk-ins (Contacts) since they aren't applying to study anywhere.
              tenant.industry_id === "education_consultancy" && !currentLead.tags?.includes("other") ? (
                <StudyInterestPanel
                  lead={currentLead}
                  isAdmin={isAdmin}
                  isEditor={isEditor ?? isAdmin}
                  leadScope={leadScope}
                  submissionHistory={submissionHistory}
                />
              ) : null
            }
            onBack={() => router.push(backDestination.href)}
            backLabel={backDestination.label}
            isInvestor={isRealEstate}
            onEdit={handleEdit}
            onSave={handleSave}
            onCancelEdit={cancelEditing}
            isSaving={isSaving}
            saveDisabled={Object.keys(editErrors).length > 0}
            canDelete={isAdmin}
            onDelete={handleDeleteLead}
            deleting={deleting}
            isItAgency={isItAgency}
            convertedContactId={currentLead.converted_contact_id}
            convertedContactName={convertedContactName}
            onConvertClick={() => setConvertDialogOpen(true)}
          />

          {/* Key Information (includes Stage, Assigned To, and all lead details) */}
          <KeyInfoSection
            lead={currentLead}
            stages={stages}
            currentStage={currentStage}
            stageId={stageId}
            assignedTo={assignedTo}
            teamMembers={teamMembers}
            assignableMembers={assignableMembers}
            stageScopedAssignees={stageScopedAssignees}
            userId={userId}
            isAdmin={isAdmin}
            isEditor={isEditor}
            canEdit={canEdit}
            canAssign={canAssign}
            onStageChange={handleStageChange}
            onAssignmentChange={handleAssignmentChange}
            entity={entity}
            industry={industry}
            industryId={tenant.industry_id}
            submissionHistory={submissionHistory}
            isEditing={isEditing}
            draft={draft}
            editErrors={editErrors}
            onDraftChange={updateDraft}
            maxBranches={maxBranches}
            userBranchId={userBranchId ?? null}
            leadScope={leadScope ?? "all"}
            onLeadTypeChange={async (newType) => {
              try {
                await fetch(`/api/v1/leads/${currentLead.id}`, {
                  method: "PATCH",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ lead_type: newType }),
                });
                toast.success(`Changed to ${newType}`);
              } catch {
                toast.error("Couldn't update lead type. Try again.");
              }
            }}
            leadLists={leadLists}
            activeLeadLists={activeLeadLists}
            nextPositionMembers={nextPositionMembers}
            revertTargetUserId={revertTargetUserId}
            revertTargetName={revertTargetName}
            revertTargetMembers={revertTargetMembers}
            canMoveWithoutChain={canMoveWithoutChain}
            stageAssigneeMap={stageAssigneeMap}
            onListChange={requestListChange}
            onSaveTripFields={async (fields) => {
              // Merge against live state (not the stale `lead` prop) so a trip
              // save doesn't clobber an itinerary saved earlier this session.
              const merged = { ...customFields, ...fields };
              const res = await fetch(`/api/v1/leads/${currentLead.id}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ custom_fields: merged }),
              });
              if (!res.ok) throw new Error("Couldn't save trip details. Try again.");
              setCustomFields(merged);
              toast.success("Trip details saved");
            }}
            onQualify={openQualifyDialog}
            onPrecheckNext={precheckApplications}
          />
        </div>

        {/* Center Content */}
        <div className="min-w-0">
          <LeadTabs
            ref={notesTabRef}
            lead={currentLead}
            notes={notes}
            activities={activities}
            teamMemberEmails={teamMemberEmails}
            teamMemberNames={teamMemberNames}
            customFields={customFields}
            activeTab={activeTab}
            onTabChange={setActiveTab}
            onNotesChange={handleNotesChange}
            onCustomFieldsChange={handleCustomFieldsChange}
            checklists={checklists}
            onChecklistsChange={handleChecklistsChange}
            isAdmin={isAdmin}
            canEdit={canEdit}
            canManageNotes={canManageNotes}
            currentUserId={userId}
            industryId={tenant.industry_id}
            tenantName={tenant.name}
            tenantLogoUrl={tenant.logo_url}
            projectBoardEnabled={projectBoardEnabled}
            submissionHistory={submissionHistory}
            onLeadUpdate={(patch) => setCurrentLead((prev) => ({ ...prev, ...patch } as Lead))}
            restrictContactFields={collaboratorOnlyEdit}
            onSaveItinerary={async (itinerary) => {
              // Merge against live state (not the stale `lead` prop) so saving the
              // itinerary doesn't clobber trip fields saved earlier this session.
              const merged = { ...customFields, itinerary };
              const res = await fetch(`/api/v1/leads/${currentLead.id}`, {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ custom_fields: merged }),
              });
              if (!res.ok) throw new Error("Couldn't save itinerary. Try again.");
              setCustomFields(merged);
            }}
          />
        </div>

        {/* Right Sidebar — same sticky-until-its-own-content-ends behavior (and
            same max-h/overflow-y-auto safety net for taller-than-viewport
            content) as the left sidebar — see comment there. Only from xl
            where this becomes a real third column; at lg it's stacked
            full-width below the others, where sticky would make no sense. */}
        <div className="lg:col-span-full xl:col-span-1 xl:sticky xl:top-4 xl:self-start xl:max-h-[calc(100vh-2rem)] xl:overflow-y-auto scroll-shadows no-scrollbar">
          {tenant.industry_id === "education_consultancy" ? (
            <div className="space-y-4">
              {applicationsActive ? (
                <>
                  {consentEnabled && (
                    <ConsentCard
                      leadId={currentLead.id}
                      tenantId={tenant.id}
                      consentEnabled={consentEnabled}
                      consentSigned={consentSigned}
                      showCopyLink
                      showCollapsedStatus
                      profileKey={consentProfileKey(currentLead)}
                      onOpenStudentDetails={() => {
                        notesTabRef.current?.openStudentDetails();
                      }}
                      canManage={canManageApplications ?? isAdmin}
                      canManageFee={isAdmin}
                      canOverrideProfileCheck={isAdmin}
                      onSignedChange={setConsentSignedState}
                      feeStatus={currentLead.pre_app_fee_status}
                      feeAmount={currentLead.pre_app_fee_amount}
                      feeNotes={currentLead.pre_app_fee_notes}
                    />
                  )}
                  <ApplicationsCard
                    leadId={currentLead.id}
                    canManage={canManageApplicationPanel ?? canManageApplications ?? isAdmin}
                    disabled={consentEnabled && !consentSignedState && role !== "owner"}
                    isOwner={role === "owner"}
                  />
                </>
              ) : (
                <ManagementPanel lead={currentLead} />
              )}
              {classesActive && (
                <ClassesCard
                  leadId={currentLead.id}
                  canManage={canEnroll ?? isAdmin}
                />
              )}
              {checkInActive && (
                <CheckInHistoryCard
                  leadId={currentLead.id}
                  teamMemberNames={teamMemberNames}
                  teamMemberEmails={teamMemberEmails}
                />
              )}
              {documentsActive && (
                <ApplicantDocumentsCard
                  leadId={currentLead.id}
                  canManage={canEdit ?? isAdmin}
                  currentUserId={userId}
                  isAdmin={isAdmin}
                  variant="summary"
                  onViewAll={() => notesTabRef.current?.openDocuments()}
                />
              )}
            </div>
          ) : isRealEstate ? (
            <div className="space-y-4">
              <InvestorProfileCard
                leadId={currentLead.id}
                customFields={customFields}
                canEdit={canEdit}
              />
              <CommitmentsPanel leadId={currentLead.id} canManage={isAdmin} />
              <InvestorCommsCard leadId={currentLead.id} canManage={isAdmin} />
              {/* Subscription Agreement — reuses the consent e-sign spine with
                  real_estate labels + no education processing-fee section. */}
              <ConsentCard
                leadId={currentLead.id}
                tenantId={tenant.id}
                consentEnabled={true}
                consentSigned={false}
                canManage={isAdmin}
                canManageFee={isAdmin}
                showProcessingFee={false}
                labels={{
                  sectionTitle: "Subscription Agreement",
                  docLabel: "Subscription Agreement",
                  requiredTitle: "Subscription Agreement required",
                  requiredHelp:
                    "This investor must sign the Subscription Agreement before their commitment can be marked Subscribed.",
                  awaitingHelp: "Subscription Agreement sent · awaiting investor signature",
                  signedTitle: "Subscription Agreement signed",
                }}
              />
              <ManagementPanel lead={currentLead} />
            </div>
          ) : (
            <ManagementPanel lead={currentLead} />
          )}
        </div>
      </div>

      {isItAgency && !lead.converted_contact_id && (
        <ConvertLeadDialog
          leadId={currentLead.id}
          leadFirstName={currentLead.first_name}
          leadLastName={currentLead.last_name}
          leadEmail={currentLead.email}
          leadPhone={currentLead.phone}
          leadAccountId={currentLead.account_id}
          open={convertDialogOpen}
          onOpenChange={setConvertDialogOpen}
        />
      )}

      {/* Qualify dialog — education_consultancy only */}
      <Dialog open={qualifyOpen} onOpenChange={setQualifyOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Qualify Lead</DialogTitle>
          </DialogHeader>

          <div className="space-y-4 py-2">
            {/* Destinations multi-select */}
            <DestinationsMultiSelect
              selected={qualifyDests}
              onChange={setQualifyDests}
              options={destOptions}
              label="Interested Destinations"
              optional={false}
            />

            {/* Field of Study */}
            <div className="space-y-1.5">
              <p className="text-sm font-medium">Field of Study</p>
              <Select value={qualifyField || "__none__"} onValueChange={(v) => setQualifyField(v === "__none__" ? "" : v)}>
                <SelectTrigger>
                  <SelectValue placeholder="Select field" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">
                    <span className="text-muted-foreground">Not specified</span>
                  </SelectItem>
                  {fieldsOfStudy.map((f) => (
                    <SelectItem key={f} value={f}>{f}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Degree Level */}
            <div className="space-y-1.5">
              <p className="text-sm font-medium">Degree Level</p>
              <Select value={qualifyDegree || "__none__"} onValueChange={(v) => setQualifyDegree(v === "__none__" ? "" : v)}>
                <SelectTrigger>
                  <SelectValue placeholder="Select level" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">
                    <span className="text-muted-foreground">Not specified</span>
                  </SelectItem>
                  {studyLevels.map((lvl) => (
                    <SelectItem key={lvl} value={lvl}>{lvl}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            {/* Optional note */}
            <div className="space-y-1.5">
              <p className="text-sm font-medium">Note <span className="text-muted-foreground font-normal">(optional)</span></p>
              <textarea
                value={qualifyNote}
                onChange={(e) => setQualifyNote(e.target.value)}
                placeholder="Add a note about this qualification…"
                rows={3}
                className="w-full px-3 py-2 text-sm border border-input rounded-md bg-background focus:outline-none focus:ring-2 focus:ring-ring resize-none"
              />
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setQualifyOpen(false)} disabled={qualifying}>
              Cancel
            </Button>
            <Button onClick={handleQualifySubmit} disabled={qualifying}>
              {qualifying ? (
                <>
                  <CircleNotchIcon className="h-4 w-4 mr-2 animate-spin" />
                  Qualifying…
                </>
              ) : (
                "Qualify →"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ApplicationsGateDialog
        missing={gateMissing}
        onClose={() => setGateMissing(null)}
        onEditProfile={
          canEdit && gateMissing && parseBasicInfoMissing(gateMissing).length > 0
            ? () => {
                const parts = parseBasicInfoMissing(gateMissing);
                setGateMissing(null);
                notesTabRef.current?.openStudentDetails(parts);
              }
            : undefined
        }
      />

      <ProspectQualificationDialog
        lead={currentLead as unknown as Record<string, unknown>}
        open={!!pendingProspectMove}
        onConfirm={async (patch) => {
          if (!pendingProspectMove) return;
          await performListMove(
            pendingProspectMove.listId,
            pendingProspectMove.archiveReason,
            pendingProspectMove.assignToUserId,
            patch
          );
          setPendingProspectMove(null);
        }}
        onCancel={() => setPendingProspectMove(null)}
      />

      <ProspectQualificationDialog
        lead={currentLead as unknown as Record<string, unknown>}
        open={!!pendingAssignGate}
        onConfirm={confirmAssignQualification}
        onCancel={() => setPendingAssignGate(null)}
      />
    </div>
      {confirmDialog}
    </EditSessionProvider>
  );
}
