"use client";

import { useState, useEffect, useMemo, useCallback } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  ArrowLeftIcon,
  CaretUpIcon,
  CaretDownIcon,
  PencilSimpleIcon,
  XIcon,
  GraduationCapIcon,
  MapPinIcon,
  CalendarIcon,
  UserPlusIcon,
  FileTextIcon,
  ShieldCheckIcon,
  CircleIcon,
} from "@/components/icons";
import { toast } from "sonner";
import { Card, CardContent } from "@/components/ui/card";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { DialogKeyHint } from "@/components/ui/dialog";
import { getLeadFullName } from "@/components/dashboard/lead/lead-name";
import { StudentContactHeader } from "../../lead-detail/student-contact-header";
import { ApplicationDeleteMenu, ApplicationMoreMenu } from "../components/application-more-menu";
import { consentProfileKey } from "@/lib/consent/readiness";
import { ConsentCard } from "../components/consent-card";
import { OtherApplicationsSection } from "../components/other-applications";
import { StageStepperHorizontal } from "../components/stage-stepper-horizontal";
import { StageMoveBlock, StageMoveConfirm } from "../components/stage-move-controls";
import { useStageMove } from "../hooks/use-stage-move";
import type { RequirementField } from "../lib/stage-requirements";
import { composeOrMailto } from "@/industries/_shared/features/email/lib/compose-bus";
import { nextStage } from "../lib/stage-move";
import { resolvePipelineStages } from "../lib/pipeline-stages";
import { ApplicationTabs } from "../components/application-tabs";
import { useApplicationReferenceData } from "../hooks/use-application-reference-data";
import { useEduTaxonomy } from "@/hooks/use-edu-taxonomy";
import { EditApplicationDialog } from "../components/edit-application-dialog";
import { BOARD_BACK_PARAM, applicationDetailHref, boardBackHref } from "../lib/applications-url";
import {
  boardQueryOf, fetchAdjacentApplicationId, readApplicationNav, resolveApplicationNav, writeApplicationNav,
  type ApplicationNavContext,
} from "../lib/application-nav";
import { stageReachedDates } from "../lib/stage-dates";
import { NavButton } from "../../record-preview/record-preview";
import { shouldHandleNavKey } from "../../record-preview/lib/nav";
import { CARD_FRAME } from "../../lead-detail/ui";
import { addedLabel } from "../../lead-detail/left-column";
import { DetailRow } from "../../lead-detail/details";
import { statusTint } from "../../lead-detail/lib/status-tint";
import { RailSection } from "../../lead-detail/right-rail";
import type { Application, ApplicationStage, Lead } from "@/types/database";
import type { LeadActivity } from "@/lib/supabase/queries";
import { normalizeDestinations, normalizeFieldOfStudy, normalizeDegreeLevel } from "@/lib/leads/destination-normalize";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/date";

// EDGEX-191 one spacing scale for the three columns: columns p-3, cards p-4 (Card's own py-6 removed), space-y-3 between cards.
// Same type scale as the lead page (right rail section titles, Details grid keys / values), EDGEX-193.
const LABEL = "block text-[12px] font-medium leading-4 text-black/[.63]";
const VALUE = "text-[14px] font-medium leading-5 text-[#101112]";
/** A Details value (EDGEX-216: only filled rows are shown, so there is no empty dash any more). */
function V({ children, className }: { children: React.ReactNode; className?: string }) {
  return <p className={`${VALUE} ${className ?? ""}`}>{children}</p>;
}
const THIN_SCROLL = "[scrollbar-color:#d0d3d7_transparent] [scrollbar-width:thin]";
const SECTION_BOX = "rounded-[12px] p-3 shadow-[inset_0_0_0_1px_#eeeff1]";
const CARD_CLASS = "rounded-lg border py-0 shadow-none";


interface ApplicationDetailPageProps {
  application: Application;
  stages: ApplicationStage[];
  fullLead: Lead | null;
  /** EDGEX-271: the student's lead status (read-only), shown in the left column. */
  leadStatus?: { name: string; color: string | null } | null;
  activityTimeline: LeadActivity[];
  canEdit: boolean;
  canDelete: boolean;
  /** Processing fee is owner/admin-only, stricter than canEdit (branch-manager/assignee). */
  canManageFee: boolean;
  /** Owner/admin (isOwnerOrAdmin) — may "Send anyway" on an incomplete student profile. */
  canOverrideProfileCheck?: boolean;
  /** Role is exactly "owner": skips the "still needed" stage checks (EDGEX-183 / EDGEX-270). */
  isOwner?: boolean;
  currentUserId: string;
  /** Tenant's default pipeline — last-resort stage list for an application whose pipeline can't be resolved. */
  defaultPipelineId?: string | null;
}

export function ApplicationDetailPage({
  application: initialApplication,
  stages,
  fullLead,
  leadStatus = null,
  activityTimeline,
  canEdit,
  canDelete,
  canManageFee,
  canOverrideProfileCheck = false,
  isOwner = false,
  currentUserId,
  defaultPipelineId = null,
}: ApplicationDetailPageProps) {
  const router = useRouter();
  const searchParams = useSearchParams();

  // If opened from a lead's Applications card (?from=lead&leadId=...), back nav
  // should return there instead of the global Applications board.
  const fromLeadId = searchParams.get("from") === "lead" ? searchParams.get("leadId") : null;
  // From the board: back to the board with its filters (?back=, same-origin board path only, B3).
  const backHref = fromLeadId ? `/leads/${fromLeadId}` : boardBackHref(searchParams.get(BOARD_BACK_PARAM));
  const backLabel = fromLeadId ? "Back to Lead" : "Uni applications";

  const [application, setApplication] = useState<Application>(initialApplication);
  const [teamMemberEmails, setTeamMemberEmails] = useState<Record<string, string>>({});
  const [teamMemberNames, setTeamMemberNames] = useState<Record<string, string>>({});

  const [editOpen, setEditOpen] = useState(false);
  // EDGEX-270: the field an "Add" link wants Edit application to land on (null = the normal open).
  const [editFocus, setEditFocus] = useState<RequirementField | null>(null);
  // The student card's Note / Task buttons ask the tabs to open that tab's add box (a fresh nonce each click).
  const [tabRequest, setTabRequest] = useState<{ kind: "note" | "task"; nonce: number } | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const {
    agents, partnerColleges, countries: countryOptions, intakeMonths, intakeYears,
    createPartnerCollege, createProgram, fetchDistinctProgramNames,
  } = useApplicationReferenceData();
  const { studyLevels, fieldsOfStudy } = useEduTaxonomy();

  const stageDates = useMemo(() => stageReachedDates(activityTimeline), [activityTimeline]);
  const currentStage = stages.find((s) => s.id === application.stage_id);
  const appPipelineId = (application as { pipeline_id?: string | null }).pipeline_id ?? null;
  // One pipeline only — never every pipeline's stages (see resolvePipelineStages).
  const pipelineStages = useMemo(
    () => resolvePipelineStages(stages, appPipelineId, application.stage_id, defaultPipelineId),
    [stages, appPipelineId, application.stage_id, defaultPipelineId],
  );
  const leadId =
    (application.leads as { id?: string } | null)?.id ?? application.lead_id;

  // Fetch team member emails for timeline display
  useEffect(() => {
    fetch("/api/v1/team")
      .then((r) => r.json())
      .then((j) => {
        const emails: Record<string, string> = {};
        const names: Record<string, string> = {};
        for (const m of j.data ?? []) {
          if (m.user_id && m.email) emails[m.user_id] = m.email;
          if (m.user_id && m.name) names[m.user_id] = m.name;
        }
        setTeamMemberEmails(emails);
        setTeamMemberNames(names);
      })
      .catch(() => {});
  }, []);

  // The edit dialog saved: show the new values and refresh the server data (same as the old inline save).
  function handleEditSaved(updated: Application) {
    setApplication(updated);
    router.refresh();
  }

  const handleStageChange = useCallback((newStageId: string, newStatus: string, offerType?: Application["offer_type"], appliedDate?: string | null) => {
    setApplication((prev) => ({
      ...prev,
      stage_id: newStageId,
      status: newStatus,
      // EDGEX-230: the server moves offer_type with the stage; show it without waiting for the refresh.
      ...(offerType !== undefined ? { offer_type: offerType } : {}),
      // EDGEX-233: the Applied date is filled in by the server on reaching the submit stage (Undo clears it).
      ...(appliedDate !== undefined ? { applied_date: appliedDate } : {}),
      application_stages: stages.find((s) => s.id === newStageId) ?? prev.application_stages,
    }));
    router.refresh();
  }, [stages, router]);

  // EDGEX-216 item 4: the ONE stage-move path for the button, its menu, the Stage tile link and the stage bar.
  const stageMove = useStageMove({
    applicationId: application.id, stages: pipelineStages, currentStageId: application.stage_id, canManage: canEdit, onStageChange: handleStageChange, offerType: application.offer_type, appliedDate: application.applied_date,
  });
  const next = nextStage(pipelineStages, application.stage_id);

  async function handleDelete() {
    setDeleting(true);
    try {
      const res = await fetch(`/api/v1/applications/${application.id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Couldn't delete. Try again.");
      toast.success("Application deleted");
      router.push(backHref);
    } catch {
      toast.error("Couldn't delete application. Try again.");
      setDeleting(false);
    }
  }

  // Build a minimal Lead shape for the student card from fullLead or the embedded join
  const leadForCard: Lead | null = fullLead ?? (() => {
    const embedded = application.leads as { id: string; first_name: string | null; last_name: string | null; email: string | null } | null;
    if (!embedded) return null;
    return {
      id: embedded.id,
      first_name: embedded.first_name,
      last_name: embedded.last_name,
      email: embedded.email,
    } as Lead;
  })();

  // Who created this application — derived from the "application.created" audit entry.
  const creatorId = activityTimeline.find((a) => a.action === "application.created")?.user_id ?? null;
  const createdByEmail = creatorId ? (teamMemberEmails[creatorId] ?? null) : null;
  const createdByName = creatorId ? (teamMemberNames[creatorId] ?? null) : null;
  // "Added Nov 5 · Manual entry" under the name, from the student lead already loaded (no extra fetch; a missing part is left out).
  const studentSource = fullLead?.intake_source ? fullLead.intake_source.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase()) : null;
  const studentCreated = fullLead?.created_at ? `Added ${addedLabel(fullLead.created_at)}${studentSource ? ` · ${studentSource}` : ""}` : studentSource;
  const createdBy = createdByName ?? createdByEmail;
  const agentName = application.agent_id ? (agents.find((a) => a.id === application.agent_id)?.name ?? null) : null;

  // Details (EDGEX-216 C/D): only the facts the header does NOT already show, and only rows with a value.
  // Offer type is not shown anywhere in the UI (EDGEX-230); the stored value is still kept in step by the server.
  type DetailItem = { label: string; value: string | null; className?: string };
  const detailRows = ([
    { label: "Degree level", value: normalizeDegreeLevel(application.degree_level) ?? null },
    { label: "Field of study", value: normalizeFieldOfStudy(application.field_of_study) ?? null },
    { label: "Applied date", value: application.applied_date ? formatDate(application.applied_date) : null },
  ] as DetailItem[]).filter((r): r is DetailItem & { value: string } => !!r.value);

  // ── prev / next (edgex.applicationNav): arrows + counter only when THIS application is in the stored context ──
  const [navCtx, setNavCtx] = useState<ApplicationNavContext | null>(null);
  useEffect(() => { setNavCtx(readApplicationNav()); }, [initialApplication.id]);
  const nav = useMemo(() => resolveApplicationNav(navCtx, initialApplication.id), [navCtx, initialApplication.id]);
  // Never step away while a delete is running or while the edit dialog is open (unsaved changes).
  const navBusy = deleting || editOpen;
  const goApplication = useCallback(
    async (dir: "next" | "prev") => {
      if (!nav || !navCtx || navBusy) return;
      const open = (id: string, ctx: ApplicationNavContext) => router.push(applicationDetailHref(id, boardQueryOf(ctx.href)));
      const direct = dir === "next" ? nav.nextId : nav.prevId;
      if (direct) { open(direct, navCtx); return; }
      if (dir === "next" ? !nav.hasNext : !nav.hasPrev) return;
      const adj = await fetchAdjacentApplicationId(navCtx, dir);
      if (!adj) { toast.error("Couldn't load the next application"); return; }
      writeApplicationNav(adj.ctx);
      open(adj.id, adj.ctx);
    },
    [nav, navCtx, navBusy, router],
  );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!shouldHandleNavKey(e.target)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      const k = e.key.toLowerCase();
      if (k === "j") { e.preventDefault(); void goApplication("next"); }
      else if (k === "k") { e.preventDefault(); void goApplication("prev"); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [goApplication]);

  return (
    <div className="flex h-full min-h-[520px] flex-col overflow-hidden bg-white font-medium" data-testid="application-detail">
      {/* Header strip (48px): back, prev/next, counter, then the actions (same frame as the Lead page) */}
      <header className="flex h-12 flex-none items-center gap-1 border-b border-[#e8e9eb] px-3" data-testid="application-header-strip">
        <Link
          href={backHref}
          className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-[8px] px-1.5 text-[14px] text-black/[.63] outline-none hover:bg-[#f6f7f9] focus-visible:ring-2 focus-visible:ring-[#266df0]/50"
        >
          <ArrowLeftIcon className="size-[14px]" aria-hidden />
          {backLabel}
        </Link>
        {nav && (
          <>
            <span aria-hidden className="mx-1.5 h-4 w-px bg-[#e8e9eb]" />
            <span className="inline-flex gap-1" data-testid="application-nav">
              <NavButton label="Previous application" kbd="K" disabled={!nav.hasPrev || navBusy} onClick={() => void goApplication("prev")}><CaretUpIcon className="size-[14px]" /></NavButton>
              <NavButton label="Next application" kbd="J" disabled={!nav.hasNext || navBusy} onClick={() => void goApplication("next")}><CaretDownIcon className="size-[14px]" /></NavButton>
            </span>
            <span className="ml-1.5 text-[12px] font-medium leading-4 text-black/[.63]" data-testid="application-nav-counter">
              {nav.position.toLocaleString()} of {nav.total.toLocaleString()}<span className="max-[430px]:hidden"> in {nav.viewLabel}</span>
            </span>
          </>
        )}
        <span className="flex-1" />
        {(canEdit || canDelete) && (
          <>
            {canEdit && (
              <button type="button" aria-label="Edit application" onClick={() => setEditOpen(true)} className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-[8px] px-2 text-[14px] text-black/[.63] outline-none hover:bg-[#f6f7f9] focus-visible:ring-2 focus-visible:ring-[#266df0]/50 disabled:opacity-40">
                <PencilSimpleIcon className="size-[14px]" aria-hidden /><span className="max-[430px]:hidden">Edit</span>
              </button>
            )}
            {canDelete && <ApplicationDeleteMenu onDelete={() => setDeleteOpen(true)} />}
          </>
        )}
      </header>

      {/* Stage bar: its own full-width card above the two columns (was cramped inside the middle column). */}
      <section
        aria-label="Application stage"
        data-testid="application-stage-card"
        className={`max-h-[45vh] flex-none overflow-y-auto border-b border-[#e8e9eb] px-3 py-2.5 ${THIN_SCROLL}`}
      >
        <StageStepperHorizontal
          stages={pipelineStages}
          currentStageId={application.stage_id}
          canManage={canEdit}
          onRequestMove={stageMove.request}
          movingTo={stageMove.movingTo}
          stageDates={stageDates}
        />
      </section>

      <div className={`flex min-h-0 flex-1 max-[1199px]:flex-col max-[1199px]:overflow-y-auto ${CARD_FRAME}`}>
        {/* ── LEFT 320: student ── */}
        <aside aria-label="Student" data-testid="application-left" className={`w-[304px] flex-none overflow-y-auto border-r border-[#e8e9eb] pb-4 min-[1440px]:w-[320px] ${THIN_SCROLL} max-[1199px]:w-full max-[1199px]:overflow-visible max-[1199px]:border-r-0`}>
          {leadForCard ? (
            // Same open student block as the lead page (EDGEX-193 / EDGEX-211): no box, contact lines, then Email · Call · WhatsApp · Note · Task · ···.
            <div data-testid="application-student-card">
              <StudentContactHeader
                className="px-4 pb-3 pt-4"
                name={getLeadFullName(leadForCard, "Unnamed student")}
                displayId={leadForCard.display_id ?? null}
                created={studentCreated}
                phone={leadForCard.phone} email={leadForCard.email}
                // EDGEX-238: opens the EdgeX email pop-up (student pre-filled, linked to the lead); mailto when it cannot send in-app.
                onEmail={() => { if (leadForCard.email) void composeOrMailto({ to: leadForCard.email, leadId: leadForCard.id, firstName: leadForCard.first_name, lastName: leadForCard.last_name }); }}
                onNote={() => setTabRequest((r) => ({ kind: "note", nonce: (r?.nonce ?? 0) + 1 }))}
                onTask={() => setTabRequest((r) => ({ kind: "task", nonce: (r?.nonce ?? 0) + 1 }))}
                more={<ApplicationMoreMenu applicationId={application.id} />}
                shortcutHints={false}
              />
              {/* EDGEX-234: the Move block (lead-page look) sits under the quick actions; hidden for people who can't edit. */}
              {canEdit && pipelineStages.length > 0 && (
                <div className="pb-2">
                  <StageMoveBlock
                    stages={pipelineStages} currentStageId={application.stage_id} move={stageMove} stageChangedAt={application.stage_changed_at}
                    values={application} isOwner={isOwner} onAdd={(field) => { setEditFocus(field); setEditOpen(true); }}
                  />
                </div>
              )}
              {fullLead && (
                <div className="px-4 pb-1">
                  <Link href={`/leads/${leadId}`} className="inline-block rounded-[4px] text-[13px] text-[#6b6f76] outline-none hover:text-[#101112] focus-visible:ring-2 focus-visible:ring-[#266df0]/50">
                    View student record →
                  </Link>
                </div>
              )}
            </div>
          ) : (
            <div className="p-3">
              <Card className={CARD_CLASS}>
                <CardContent className="p-4 text-sm text-muted-foreground text-center">
                  Student not found
                </CardContent>
              </Card>
            </div>
          )}

          {/* Created by: a property row like Assignee on the lead page, only when someone is recorded (EDGEX-216 D1).
              Notes are no longer here: they live in the Notes tab and the Overview's Notes section (EDGEX-216 B). */}
          {(createdBy || leadStatus) && (
            <div className="mt-2.5 px-2.5" role="list" aria-label="Application properties">
              {createdBy && <DetailRow icon={<UserPlusIcon />} label="Created by">{createdBy}</DetailRow>}
              {/* EDGEX-271: the lead's status, read-only: deciding whether to drop an application needs it, and it was a trip to the lead and back. */}
              {leadStatus && (
                <DetailRow icon={<CircleIcon />} label="Lead status">
                  <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: statusTint(leadStatus.color).dot }} aria-hidden />
                  <span className="min-w-0 truncate" data-testid="lead-status-value">{leadStatus.name}</span>
                </DetailRow>
              )}
            </div>
          )}

          {fullLead && (
            // Pre-application sits under the student (EDGEX-216 E): same section pattern, title outside, the card below.
            <div className="mt-2.5 px-3">
              <RailSection icon={<ShieldCheckIcon />} title="Pre-application" testId="app-consent">
                <ConsentCard
                  leadId={leadId}
                  tenantId={fullLead.tenant_id}
                  consentEnabled={true}
                  consentSigned={false}
                  canManage={canEdit}
                  canManageFee={canManageFee}
                  canOverrideProfileCheck={canOverrideProfileCheck}
                  showCollapsedStatus
                  hideTitle
                  profileKey={consentProfileKey(fullLead)}
                  feeStatus={fullLead.pre_app_fee_status}
                  feeAmount={fullLead.pre_app_fee_amount}
                  feeNotes={fullLead.pre_app_fee_notes}
                />
              </RailSection>
            </div>
          )}
        </aside>

        {/* ── MIDDLE: header + tabs ── */}
        <main data-testid="application-middle" className={`flex min-w-0 flex-1 flex-col overflow-y-auto ${THIN_SCROLL} max-[1199px]:flex-none max-[1199px]:overflow-visible`}>
          <div className="space-y-3 border-b border-[#e8e9eb] p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-start gap-2">
                    <GraduationCapIcon className="mt-0.5 h-4 w-4 text-muted-foreground shrink-0" />
                    <h1 className="line-clamp-2 min-w-0 text-[18px] font-semibold leading-6 tracking-[-.01em]" title={application.university_name}>{application.university_name}</h1>
                  </div>
                  <p className="m-0 mt-0.5 line-clamp-2 text-[14px] leading-5 text-black/[.63]" title={application.program_name}>{application.program_name}</p>
                  <div className="flex items-center gap-3 mt-2 flex-wrap">
                    {application.intake_term && (
                      <span className="text-xs text-muted-foreground">{application.intake_term}</span>
                    )}
                    {application.countries && application.countries.length > 0 && (
                      <span className="flex items-center gap-1 text-xs text-muted-foreground">
                        <MapPinIcon className="h-3 w-3" />
                        {normalizeDestinations(application.countries).join(", ")}
                      </span>
                    )}
                    {application.application_deadline && (
                      <span className="flex items-center gap-1 text-xs text-muted-foreground">
                        <CalendarIcon className="h-3 w-3" />
                        {formatDate(application.application_deadline)}
                      </span>
                    )}
                  </div>
                </div>
              </div>
          </div>

          <div className="flex min-h-0 flex-1 flex-col">
            <ApplicationTabs
                applicationId={application.id}
                timeline={activityTimeline}
                teamMemberEmails={teamMemberEmails}
                teamMemberNames={teamMemberNames}
                currentUserId={currentUserId}
                leadId={leadId}
                canAttach={canEdit}
                offerType={application.offer_type}
                isAdmin={canOverrideProfileCheck}
                application={application}
                stage={currentStage ?? null}
                lead={fullLead}
                assigneeId={application.assigned_to ?? fullLead?.assigned_to ?? null}
                canEdit={canEdit}
                request={tabRequest}
                nextStageName={canEdit ? next?.name ?? null : null}
                onMoveNext={() => { if (next) stageMove.request(next); }}
                onEditApplication={canEdit ? () => setEditOpen(true) : undefined}
                agentName={agentName}
            />
          </div>
        </main>

        {/* ── RIGHT: Details (EDGEX-234; Other applications goes under it) ── */}
        <aside aria-label="Application details" data-testid="application-right" className={`w-[296px] flex-none overflow-y-auto border-l border-[#e8e9eb] px-3 pb-4 pt-1 min-[1440px]:w-[320px] ${THIN_SCROLL} max-[1199px]:w-full max-[1199px]:overflow-visible max-[1199px]:border-l-0 max-[1199px]:border-t`}>
          {/* Details (EDGEX-234: back in the right column). Only the facts the header does NOT already show, and only rows with a value. */}
          <div>
            <RailSection icon={<FileTextIcon />} title="Details" testId="app-details">
              {detailRows.length > 0 ? (
                <div className={SECTION_BOX}>
                  <div className="grid grid-cols-2 gap-x-4 gap-y-3">
                    {detailRows.map((r) => (
                      <div key={r.label} className="space-y-1">
                        <span className={LABEL}>{r.label}</span>
                        <V className={r.className}>{r.value}</V>
                      </div>
                    ))}
                  </div>
                </div>
              ) : (
                // Empty state: icon tile, title, one line, and "+ Add details" for people who can edit.
                <div className={`${SECTION_BOX} flex flex-col items-start gap-2`} data-testid="app-details-empty">
                  <span aria-hidden className="flex size-8 items-center justify-center rounded-[8px] bg-[#f3f4f6] text-[#6b6f76]">
                    <FileTextIcon className="size-4" />
                  </span>
                  <div>
                    <p className="m-0 text-[13px] font-semibold leading-5 text-[#101112]">No extra details yet</p>
                    <p className="m-0 text-[12px] leading-4 text-[#6b6f76]">Degree level, field of study, applied date and start date.</p>
                  </div>
                  {canEdit && (
                    <Button variant="outline" size="sm" onClick={() => setEditOpen(true)}>+ Add details</Button>
                  )}
                </div>
              )}
            </RailSection>
          </div>

          {/* EDGEX-234: the student's other applications, read-only (the API already scopes by role). Cards keep the board's back link. */}
          <OtherApplicationsSection
            leadId={leadId} currentId={application.id} teamMemberNames={teamMemberNames}
            studentName={leadForCard?.first_name ?? null}
            boardQuery={boardQueryOf(boardBackHref(searchParams.get(BOARD_BACK_PARAM)))}
          />
        </aside>

      </div>

      {/* Delete dialog: same alert-dialog look as the lead page's "Delete lead?" (danger icon, ↵ hint) */}
      <AlertDialog open={deleteOpen} onOpenChange={(o) => { if (!deleting) setDeleteOpen(o); }}>
        <AlertDialogContent>
          <AlertDialogHeader icon={<XIcon aria-hidden />} tone="danger">
            <AlertDialogTitle>Delete application?</AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete the application for{" "}
              <strong>{application.university_name}</strong>. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction variant="destructive" disabled={deleting} onClick={(e) => { e.preventDefault(); void handleDelete(); }}>
              {deleting ? "Deleting…" : <>Delete <DialogKeyHint>↵</DialogKeyHint></>}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <StageMoveConfirm stages={pipelineStages} currentStageId={application.stage_id} move={stageMove} />

      <EditApplicationDialog
        open={editOpen}
        onOpenChange={(o) => { setEditOpen(o); if (!o) setEditFocus(null); }}
        focusField={editFocus}
        application={application}
        studentName={leadForCard ? [leadForCard.first_name, leadForCard.last_name].filter(Boolean).join(" ") || undefined : undefined}
        onSaved={handleEditSaved}
        agents={agents}
        partnerColleges={partnerColleges}
        countryOptions={countryOptions}
        intakeMonths={intakeMonths}
        intakeYears={intakeYears}
        studyLevels={studyLevels}
        fieldsOfStudy={fieldsOfStudy}
        createPartnerCollege={createPartnerCollege}
        createProgram={createProgram}
        fetchDistinctProgramNames={fetchDistinctProgramNames}
      />
    </div>
  );
}
