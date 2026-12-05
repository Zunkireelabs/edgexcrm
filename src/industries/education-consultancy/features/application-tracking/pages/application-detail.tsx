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
  TrashIcon,
  GraduationCapIcon,
  MapPinIcon,
  CalendarIcon,
  UserPlusIcon,
} from "@/components/icons";
import { toast } from "sonner";
import { Card, CardContent } from "@/components/ui/card";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { DialogKeyHint } from "@/components/ui/dialog";
import { getLeadFullName } from "@/components/dashboard/lead/lead-name";
import { StudentContactHeader } from "../../lead-detail/student-contact-header";
import { ApplicationMoreMenu } from "../components/application-more-menu";
import { consentProfileKey } from "@/lib/consent/readiness";
import { ConsentCard } from "../components/consent-card";
import { StatusBadge } from "../components/status-badge";
import { StageStepperHorizontal } from "../components/stage-stepper-horizontal";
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
import type { Application, ApplicationStage, Lead } from "@/types/database";
import type { LeadActivity } from "@/lib/supabase/queries";
import { normalizeDestinations, normalizeFieldOfStudy, normalizeDegreeLevel } from "@/lib/leads/destination-normalize";

// EDGEX-191 one spacing scale for the three columns: columns p-3, cards p-4 (Card's own py-6 removed), space-y-3 between cards.
// Same type scale as the lead page (right rail section titles, Details grid keys / values), EDGEX-193.
const SECTION_HEADING = "text-[14px] font-medium leading-5 text-black/[.63]";
const CONSENT_HEADING = "[&_button[aria-expanded]>span:first-child>span:first-child]:!text-[14px] [&_button[aria-expanded]>span:first-child>span:first-child]:!font-medium [&_button[aria-expanded]>span:first-child>span:first-child]:!normal-case [&_button[aria-expanded]>span:first-child>span:first-child]:!leading-5 [&_button[aria-expanded]>span:first-child>span:first-child]:!tracking-normal [&_button[aria-expanded]>span:first-child>span:first-child]:!text-black/[.63]";
const LABEL = "block text-[12px] font-medium leading-4 text-black/[.63]";
const VALUE = "text-[14px] font-medium leading-5 text-[#101112]";
/** A Details value; the empty dash is dimmed like the lead page's empty rows. */
function V({ children, className }: { children: React.ReactNode; className?: string }) {
  return <p className={`${VALUE} ${children === "—" ? "!text-black/50" : ""} ${className ?? ""}`}>{children}</p>;
}
const THIN_SCROLL = "[scrollbar-color:#d0d3d7_transparent] [scrollbar-width:thin]";
const CARD_CLASS = "rounded-lg border py-0 shadow-none";

// Stages at or beyond conditional_offer where offer_type becomes prominent
const OFFER_STAGE_POSITIONS = new Set([3, 4, 5, 6, 7, 8]);

function formatDate(dateString: string | null): string {
  if (!dateString) return "—";
  return new Date(dateString).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
}

function computeProgress(stages: ApplicationStage[], currentStageId: string): number {
  const current = stages.find((s) => s.id === currentStageId);
  if (!current) return 0;
  if (current.terminal_type === "won") return 100;
  if (current.terminal_type === "lost") return 0;
  const nonTerminal = stages.filter((s) => !s.terminal_type);
  if (nonTerminal.length === 0) return 0;
  const maxPos = Math.max(...nonTerminal.map((s) => s.position));
  if (maxPos === 0) return 0;
  return Math.round((current.position / maxPos) * 100);
}

interface ApplicationDetailPageProps {
  application: Application;
  stages: ApplicationStage[];
  fullLead: Lead | null;
  activityTimeline: LeadActivity[];
  canEdit: boolean;
  canDelete: boolean;
  /** Processing fee is owner/admin-only, stricter than canEdit (branch-manager/assignee). */
  canManageFee: boolean;
  /** Owner/admin (isOwnerOrAdmin) — may "Send anyway" on an incomplete student profile. */
  canOverrideProfileCheck?: boolean;
  currentUserId: string;
  /** Tenant's default pipeline — last-resort stage list for an application whose pipeline can't be resolved. */
  defaultPipelineId?: string | null;
}

export function ApplicationDetailPage({
  application: initialApplication,
  stages,
  fullLead,
  activityTimeline,
  canEdit,
  canDelete,
  canManageFee,
  canOverrideProfileCheck = false,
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
  const backLabel = fromLeadId ? "Back to Lead" : "Applications";

  const [application, setApplication] = useState<Application>(initialApplication);
  const [teamMemberEmails, setTeamMemberEmails] = useState<Record<string, string>>({});
  const [teamMemberNames, setTeamMemberNames] = useState<Record<string, string>>({});

  const [editOpen, setEditOpen] = useState(false);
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
  const progress = computeProgress(pipelineStages, application.stage_id);
  const showOfferType = currentStage != null && OFFER_STAGE_POSITIONS.has(currentStage.position);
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

  function handleStageChange(newStageId: string, newStatus: string) {
    setApplication((prev) => ({
      ...prev,
      stage_id: newStageId,
      status: newStatus,
      application_stages: stages.find((s) => s.id === newStageId) ?? prev.application_stages,
    }));
    router.refresh();
  }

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

  // The offer-type pill is hidden when the current stage badge already says the same thing (e.g. stage "Conditional Offer"
  // + offer_type "conditional"); kept when they differ.
  const offerPillRedundant =
    !!application.offer_type &&
    !!currentStage &&
    [`${application.offer_type} offer`, application.offer_type].includes(currentStage.name.trim().toLowerCase());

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
            {canDelete && (
              <button type="button" aria-label="Delete application" onClick={() => setDeleteOpen(true)} className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-[8px] px-2 text-[14px] text-black/[.63] outline-none hover:bg-[#f6f7f9] focus-visible:ring-2 focus-visible:ring-[#266df0]/50 disabled:opacity-40 text-destructive hover:text-destructive">
                <TrashIcon className="size-[14px]" aria-hidden />
              </button>
            )}
          </>
        )}
      </header>

      {/* Stage bar: its own full-width card above the three columns (was cramped inside the middle column). */}
      <section
        aria-label="Application stage"
        data-testid="application-stage-card"
        className={`max-h-[45vh] flex-none overflow-y-auto border-b border-[#e8e9eb] px-3 py-2.5 ${THIN_SCROLL}`}
      >
        <StageStepperHorizontal
          stages={pipelineStages}
          currentStageId={application.stage_id}
          applicationId={application.id}
          canManage={canEdit}
          onStageChange={handleStageChange}
          stageDates={stageDates}
        />
      </section>

      <div className={`flex min-h-0 flex-1 max-[1199px]:flex-col max-[1199px]:overflow-y-auto ${CARD_FRAME}`}>
        {/* ── LEFT 320: student ── */}
        <aside aria-label="Student" data-testid="application-left" className={`w-[304px] flex-none space-y-3 min-[1440px]:w-[320px] overflow-y-auto border-r border-[#e8e9eb] p-3 ${THIN_SCROLL} max-[1199px]:w-full max-[1199px]:overflow-visible max-[1199px]:border-r-0`}>
          {leadForCard ? (
            // Same student card as the lead page (EDGEX-193): contact lines, then Email · Call · WhatsApp · Note · Task · ···.
            <div className="rounded-[12px] shadow-[inset_0_0_0_1px_#eeeff1]" data-testid="application-student-card">
              <StudentContactHeader
                className="px-4 pb-3 pt-4"
                name={getLeadFullName(leadForCard, "Unnamed student")}
                displayId={leadForCard.display_id ?? null}
                phone={leadForCard.phone} email={leadForCard.email}
                // Email keeps what this page always did: open the student's mail app (not the lead page's composer).
                onEmail={() => { if (leadForCard.email) window.location.href = `mailto:${leadForCard.email}`; }}
                onNote={() => setTabRequest((r) => ({ kind: "note", nonce: (r?.nonce ?? 0) + 1 }))}
                onTask={() => setTabRequest((r) => ({ kind: "task", nonce: (r?.nonce ?? 0) + 1 }))}
                more={<ApplicationMoreMenu applicationId={application.id} />}
                shortcutHints={false}
              />
              {fullLead && (
                <div className="border-t border-[#eeeff1] px-4 py-2.5">
                  <Link href={`/leads/${leadId}`} className="block rounded-[4px] text-[13px] text-[#6b6f76] outline-none hover:text-[#101112] focus-visible:ring-2 focus-visible:ring-[#266df0]/50">
                    View student record →
                  </Link>
                </div>
              )}
            </div>
          ) : (
            <Card className={CARD_CLASS}>
              <CardContent className="p-4 text-sm text-muted-foreground text-center">
                Student not found
              </CardContent>
            </Card>
          )}

          {/* Created By: a single compact line when there is nobody to show */}
          {createdByName || createdByEmail ? (
            <Card className={CARD_CLASS}>
              <CardContent className="p-4">
                <p className={`${SECTION_HEADING} mb-2.5`}>Created by</p>
                <div className="flex items-start gap-2.5">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                    <UserPlusIcon className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="m-0 truncate text-[14px] font-medium leading-5 text-[#101112]">
                      {createdByName ?? createdByEmail}
                    </p>
                    {createdByName && createdByEmail && (
                      <p className="m-0 truncate text-[12px] text-black/50">{createdByEmail}</p>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>
          ) : (
            <p className="m-0 flex items-baseline gap-2 px-1">
              <span className={SECTION_HEADING}>Created by</span>
              <span className="text-[14px] text-black/50">—</span>
            </p>
          )}

          {/* Notes: compact line when empty */}
          {application.notes ? (
            <Card className={CARD_CLASS}>
              <CardContent className="p-4">
                <p className={`${SECTION_HEADING} mb-2.5`}>Notes</p>
                <p className="m-0 whitespace-pre-wrap text-[14px] leading-5 text-[#2b2d2f]">{application.notes}</p>
              </CardContent>
            </Card>
          ) : (
            <p className="m-0 flex items-baseline gap-2 px-1">
              <span className={SECTION_HEADING}>Notes</span>
              <span className="text-[14px] text-black/50">—</span>
            </p>
          )}
        </aside>

        {/* ── MIDDLE: header + tabs ── */}
        <main data-testid="application-middle" className={`flex min-w-0 flex-1 flex-col overflow-y-auto ${THIN_SCROLL} max-[1199px]:overflow-visible`}>
          <div className="space-y-3 border-b border-[#e8e9eb] p-4">
              <div className="flex items-start justify-between gap-3">
                <div className="flex-1 min-w-0">
                  <div className="flex items-start gap-2">
                    <GraduationCapIcon className="mt-0.5 h-4 w-4 text-muted-foreground shrink-0" />
                    <h1 className="line-clamp-2 min-w-0 text-[18px] font-semibold leading-6 tracking-[-.01em]" title={application.university_name}>{application.university_name}</h1>
                  </div>
                  <p className="m-0 mt-0.5 line-clamp-2 text-[14px] leading-5 text-black/[.63]" title={application.program_name}>{application.program_name}</p>
                  <div className="flex items-center gap-3 mt-2 flex-wrap">
                    {currentStage && (
                      <StatusBadge
                        slug={currentStage.slug}
                        name={currentStage.name}
                        color={currentStage.color}
                        terminalType={currentStage.terminal_type}
                      />
                    )}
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

                {/* Progress % */}
                <div className="shrink-0 text-right">
                  <span className="text-2xl font-bold tabular-nums">{progress}</span>
                  <span className="text-xs text-muted-foreground ml-0.5">%</span>
                  <p className="text-[10px] text-muted-foreground">progress</p>
                </div>
              </div>

              {/* Offer type badge */}
              {application.offer_type && !offerPillRedundant && (
                <span
                  className={`inline-block text-[10px] font-semibold px-2 py-0.5 rounded-full ${
                    application.offer_type === "unconditional"
                      ? "bg-teal-100 text-teal-700"
                      : "bg-yellow-100 text-yellow-700"
                  }`}
                >
                  {application.offer_type === "unconditional"
                    ? "Unconditional Offer"
                    : "Conditional Offer"}
                </span>
              )}

              <div className="text-xs text-muted-foreground border-t pt-2">
                Created {formatDate(application.created_at)} · Updated {formatDate(application.updated_at)}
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
            />
          </div>
        </main>

        {/* ── RIGHT: details + consent ── */}
        <aside aria-label="Application details" data-testid="application-right" className={`w-[296px] flex-none space-y-3 min-[1440px]:w-[340px] overflow-y-auto border-l border-[#e8e9eb] p-3 ${THIN_SCROLL} max-[1199px]:w-full max-[1199px]:overflow-visible max-[1199px]:border-l-0`}>
          <Card className={CARD_CLASS}>
            <CardContent className="space-y-3 p-4">
              <p className={SECTION_HEADING}>Details</p>

              {/* Study details — two compact columns (long fields span both); Created by lives in the left "Created By" card. */}
              <div className="grid grid-cols-2 gap-x-4 gap-y-3">
                <div className="col-span-2 space-y-1">
                  <span className={LABEL}>University</span>
                  <V>{application.university_name}</V>
                </div>

                <div className="col-span-2 space-y-1">
                  <span className={LABEL}>Program</span>
                  <V>{application.program_name}</V>
                </div>

                <div className="space-y-1">
                  <span className={LABEL}>Destination</span>
                  <V>
                    {application.countries && application.countries.length > 0
                      ? normalizeDestinations(application.countries).join(", ")
                      : "—"}
                  </V>
                </div>

                <div className="col-span-2 space-y-1">
                  <span className={LABEL}>Intake</span>
                  <V>{application.intake_term ?? "—"}</V>
                </div>

                <div className="space-y-1">
                  <span className={LABEL}>Degree Level</span>
                  <V>{normalizeDegreeLevel(application.degree_level) ?? "—"}</V>
                </div>

                <div className="space-y-1">
                  <span className={LABEL}>Field of Study</span>
                  <V>{normalizeFieldOfStudy(application.field_of_study) ?? "—"}</V>
                </div>

                <div className="space-y-1">
                  <span className={LABEL}>Deadline</span>
                  <V>{formatDate(application.application_deadline)}</V>
                </div>

                {showOfferType && (
                  <div className="space-y-1">
                    <span className={LABEL}>Offer Type</span>
                    <V className="capitalize">{application.offer_type ?? "—"}</V>
                  </div>
                )}
              </div>
            </CardContent>
          </Card>

          {/* Agent & Dates: its own card (same card style as the lead page's right rail) */}
          <Card className={CARD_CLASS}>
            <CardContent className="p-4">
              <div className="space-y-3">
                <p className={SECTION_HEADING}>Agent &amp; dates</p>

                <div className="space-y-1">
                  <span className={LABEL}>Agent</span>
                  <V>
                    {application.agent_id
                      ? (agents.find((a) => a.id === application.agent_id)?.name ?? "—")
                      : "—"}
                  </V>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <span className={LABEL}>Applied Date</span>
                    <V>{formatDate(application.applied_date ?? null)}</V>
                  </div>
                  <div className="space-y-1">
                    <span className={LABEL}>Intake / Start</span>
                    <V>{formatDate(application.intake_start_date ?? null)}</V>
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          {fullLead && (
            // Style only: the card's heading takes the sentence-case look of the other headings on this page (the shared card keeps its own uppercase title on the lead page).
            <div className={CONSENT_HEADING}>
            <ConsentCard
              leadId={leadId}
              tenantId={fullLead.tenant_id}
              consentEnabled={true}
              consentSigned={false}
              canManage={canEdit}
              canManageFee={canManageFee}
              canOverrideProfileCheck={canOverrideProfileCheck}
              showCollapsedStatus
              profileKey={consentProfileKey(fullLead)}
              feeStatus={fullLead.pre_app_fee_status}
              feeAmount={fullLead.pre_app_fee_amount}
              feeNotes={fullLead.pre_app_fee_notes}
            />
            </div>
          )}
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

      <EditApplicationDialog
        open={editOpen}
        onOpenChange={setEditOpen}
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
