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
  CheckIcon,
  CircleNotchIcon,
  TrashIcon,
  GraduationCapIcon,
  MapPinIcon,
  CalendarIcon,
  UserPlusIcon,
} from "@/components/icons";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Card, CardContent } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ContactCard } from "@/components/dashboard/lead/contact-card";
import { consentProfileKey } from "@/lib/consent/readiness";
import { ConsentCard } from "../components/consent-card";
import { StatusBadge } from "../components/status-badge";
import { StageStepperHorizontal } from "../components/stage-stepper-horizontal";
import { resolvePipelineStages } from "../lib/pipeline-stages";
import { ApplicationTabs } from "../components/application-tabs";
import { AutocompleteInput } from "../components/autocomplete-input";
import { useApplicationReferenceData, getCollegeSuggestions } from "../hooks/use-application-reference-data";
import { useEduTaxonomy } from "@/hooks/use-edu-taxonomy";
import { DestinationsMultiSelect } from "@/components/dashboard/destinations-multi-select";
import { AddUniversityWithProgramsDialog } from "../components/add-university-with-programs-dialog";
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
const SECTION_HEADING = "text-xs font-semibold uppercase tracking-wide text-muted-foreground";
const THIN_SCROLL = "[scrollbar-color:#d0d3d7_transparent] [scrollbar-width:thin]";
const CARD_CLASS = "rounded-lg border py-0 shadow-none";

// Stages at or beyond conditional_offer where offer_type becomes prominent
const OFFER_STAGE_POSITIONS = new Set([3, 4, 5, 6, 7, 8]);

// Settings-managed lookup values (intake month/year names) are admin-editable
// free text, not developer-controlled constants — they must be escaped
// before being interpolated into a RegExp pattern, or a name containing a
// metacharacter (e.g. "*Fall*") throws SyntaxError at match time.
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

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

  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // Editable detail fields (lifted from application-detail-sheet.tsx)
  const [universityName, setUniversityName] = useState("");
  const [programName, setProgramName] = useState("");
  const [intakeMonth, setIntakeMonth] = useState("");
  const [intakeYear, setIntakeYear] = useState("");
  // True only once the admin actually changes one of the Month/Year dropdowns
  // during this edit session. Guards against saveEdit() silently overwriting
  // a legacy free-text intake_term (e.g. "Sep 2026", an Excel date serial)
  // that the dropdown pre-fill couldn't cleanly parse back — see startEdit().
  const [intakeTouched, setIntakeTouched] = useState(false);
  // True when the original intake_term had real content but startEdit()
  // couldn't confidently parse BOTH Month and Year out of it (e.g. "Sep 2026"
  // — abbreviated month, only the year matches). In this case touching just
  // one dropdown must not be allowed to synthesize a value that silently
  // drops the half that never made it into the UI — see saveEdit().
  const [intakeLegacyAmbiguous, setIntakeLegacyAmbiguous] = useState(false);
  // Set when the legacy intake_term's year parses cleanly but predates the
  // Settings-managed intake_years rolling window (e.g. a migrated "September
  // 2019" record). We still know the exact value — there's no need to guess
  // or block forever — so it's injected as an extra selectable Year option
  // for this edit session instead of being unrepresentable, which would
  // otherwise leave the intakeLegacyAmbiguous guard impossible to satisfy.
  const [intakeYearLegacyOutOfRange, setIntakeYearLegacyOutOfRange] = useState<string | null>(null);
  const [countries, setCountries] = useState<string[]>([]);
  const [degreeLevel, setDegreeLevel] = useState("");
  const [fieldOfStudy, setFieldOfStudy] = useState("");
  const [deadline, setDeadline] = useState("");
  const [offerType, setOfferType] = useState<"" | "conditional" | "unconditional">("");
  const [offerLetterUrl, setOfferLetterUrl] = useState("");
  const [notes, setNotes] = useState("");
  const [agentId, setAgentId] = useState("");
  const [appliedDate, setAppliedDate] = useState("");
  const [intakeStartDate, setIntakeStartDate] = useState("");
  const {
    agents, partnerColleges, countries: countryOptions, intakeMonths, intakeYears,
    createPartnerCollege, createProgram, fetchDistinctProgramNames,
  } = useApplicationReferenceData();
  const { studyLevels, fieldsOfStudy } = useEduTaxonomy();
  const [addUniversityDialogOpen, setAddUniversityDialogOpen] = useState(false);
  const [pendingUniversityName, setPendingUniversityName] = useState("");

  // Colleges tagged to any of the selected countries (+ untagged) rank first;
  // every college stays selectable so the autocomplete's dedupe check never
  // misses one — see getCollegeSuggestions().
  const collegeSuggestions = getCollegeSuggestions(partnerColleges, countries);

  // Settings' normal rolling window, plus the current application's own
  // out-of-window legacy year if it has one — so it's an actual selectable
  // option (see intakeYearLegacyOutOfRange above) instead of silently unable
  // to satisfy the save guard.
  const yearOptions =
    intakeYearLegacyOutOfRange && !intakeYears.includes(intakeYearLegacyOutOfRange)
      ? [intakeYearLegacyOutOfRange, ...intakeYears]
      : intakeYears;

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

  async function handleCreateCollege(name: string) {
    setPendingUniversityName(name);
    setAddUniversityDialogOpen(true);
  }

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

  function startEdit() {
    setUniversityName(application.university_name ?? "");
    setProgramName(application.program_name ?? "");
    // Best-effort: existing intake_term values are inconsistent free text
    // ("Sep 2026", "September", "SEP-2026", a stray Excel date serial, etc.)
    // from before this became a dropdown. Only pre-fill Month/Year when the
    // old value clearly matches a known month (full name OR standard
    // 3-letter abbreviation — real prod data is full of the latter) and a
    // 4-digit year; otherwise leave both blank for the admin to pick fresh
    // rather than guess wrong.
    const raw = application.intake_term ?? "";
    const matchedMonth = intakeMonths.find((m) => {
      // Word-boundary-based, not a plain substring test — a bare full name
      // OR its 3-letter abbreviation can otherwise false-positive inside an
      // unrelated word ("Marching Band Fee" contains "march" as a literal
      // substring), which would wrongly mark a genuinely-unmatched legacy
      // value as a trustworthy, unambiguous parse. `intakeMonths` entries are
      // admin-editable free text (only required+maxLength validated), so
      // they're escaped before being interpolated into the pattern — an
      // unescaped regex metacharacter in a custom month name would otherwise
      // throw here and break the Edit button for every application.
      const escaped = escapeRegExp(m);
      if (new RegExp(`\\b${escaped}\\b`, "i").test(raw)) return true;
      return new RegExp(`\\b${escapeRegExp(m.slice(0, 3))}\\b`, "i").test(raw);
    });
    const rawYear = raw.match(/\b(20\d{2})\b/)?.[1];
    // A cleanly-parsed year outside Settings' rolling window (e.g. a
    // migrated record's "2019") is still a known, exact value — pre-fill it
    // and inject it as an extra Year option (see yearOptions above) rather
    // than leaving it blank and unrepresentable, which would otherwise make
    // the ambiguity guard below permanently unsatisfiable for this record.
    setIntakeMonth(matchedMonth ?? "");
    setIntakeYear(rawYear ?? "");
    setIntakeYearLegacyOutOfRange(rawYear && !intakeYears.includes(rawYear) ? rawYear : null);
    setIntakeTouched(false);
    setIntakeLegacyAmbiguous(raw.trim() !== "" && (matchedMonth == null || rawYear == null));
    setCountries(application.countries ?? []);
    setDegreeLevel(application.degree_level ?? "");
    setFieldOfStudy(application.field_of_study ?? "");
    setDeadline(application.application_deadline ?? "");
    setOfferType((application.offer_type as "" | "conditional" | "unconditional") ?? "");
    setOfferLetterUrl(application.offer_letter_url ?? "");
    setNotes(application.notes ?? "");
    setAgentId(application.agent_id ?? "");
    setAppliedDate(application.applied_date ?? "");
    setIntakeStartDate(application.intake_start_date ?? "");
    setEditing(true);
  }

  async function saveEdit() {
    if (!universityName.trim()) { toast.error("University name is required"); return; }
    if (!programName.trim()) { toast.error("Program name is required"); return; }
    // The original intake_term had content that couldn't be fully split into
    // Month + Year (e.g. "Sep 2026" — abbreviated month). Touching only one
    // of the two dropdowns is not enough information to safely replace it:
    // saving now would silently drop whichever half never got parsed. Block
    // until both are set, instead of quietly truncating real application data.
    if (intakeTouched && intakeLegacyAmbiguous && !(intakeMonth && intakeYear)) {
      toast.error("Original Intake Term (\"" + (application.intake_term ?? "") + "\") couldn't be fully read into Month + Year — please set both before saving.");
      return;
    }
    setSaving(true);
    try {
      // Only overwrite intake_term if the admin actually changed Month/Year
      // this session — otherwise preserve the original value untouched, even
      // if it's legacy free text startEdit() couldn't cleanly parse back into
      // the dropdowns. Prevents an unrelated field edit (e.g. Deadline) from
      // silently truncating or nulling a real intake date.
      const intakeTermPatch = intakeTouched
        ? [intakeMonth, intakeYear].filter(Boolean).join(" ") || null
        : application.intake_term;

      const patch: Record<string, unknown> = {
        university_name: universityName.trim(),
        program_name: programName.trim(),
        intake_term: intakeTermPatch,
        countries,
        degree_level: degreeLevel && degreeLevel !== "__none__" ? degreeLevel : null,
        field_of_study: fieldOfStudy && fieldOfStudy !== "__none__" ? fieldOfStudy : null,
        application_deadline: deadline || null,
        offer_type: offerType || null,
        offer_letter_url: offerLetterUrl.trim() || null,
        notes: notes.trim() || null,
        agent_id: agentId && agentId !== "__none__" ? agentId : null,
        applied_date: appliedDate || null,
        intake_start_date: intakeStartDate || null,
      };

      const res = await fetch(`/api/v1/applications/${application.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        const { error } = await res.json();
        throw new Error(error?.message ?? "Failed to save");
      }
      const { data } = await res.json();
      setApplication(data as Application);
      setEditing(false);
      toast.success("Application saved");
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save");
    } finally {
      setSaving(false);
    }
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
      if (!res.ok) throw new Error("Failed to delete");
      toast.success("Application deleted");
      router.push(backHref);
    } catch {
      toast.error("Failed to delete application");
      setDeleting(false);
    }
  }

  // Build a minimal Lead shape for ContactCard from fullLead or the embedded join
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
  // Never step away while a save/delete is running or while the edit form is open (unsaved changes).
  const navBusy = saving || deleting || editing;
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
        {(canEdit || canDelete) && !editing && (
          <>
            {canEdit && (
              <button type="button" aria-label="Edit application" onClick={startEdit} className="inline-flex h-7 items-center gap-1.5 whitespace-nowrap rounded-[8px] px-2 text-[14px] text-black/[.63] outline-none hover:bg-[#f6f7f9] focus-visible:ring-2 focus-visible:ring-[#266df0]/50 disabled:opacity-40">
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
        {editing && (
          <>
            <Button size="sm" variant="outline" aria-label="Cancel edit" onClick={() => setEditing(false)} disabled={saving} className="h-7 px-2">
              <XIcon className="h-3.5 w-3.5" />
            </Button>
            <Button
              size="sm"
              aria-label="Save changes"
              onClick={saveEdit}
              disabled={saving || !universityName.trim() || !programName.trim()}
              className="h-7 px-2"
            >
              {saving ? <CircleNotchIcon className="h-3.5 w-3.5 animate-spin" /> : <CheckIcon className="h-3.5 w-3.5" />}
            </Button>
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
        <aside aria-label="Student" data-testid="application-left" className={`w-[276px] flex-none space-y-3 min-[1440px]:w-[320px] overflow-y-auto border-r border-[#e8e9eb] p-3 ${THIN_SCROLL} max-[1199px]:w-full max-[1199px]:overflow-visible max-[1199px]:border-r-0`}>
          {leadForCard ? (
            <ContactCard
              lead={leadForCard}
              footerSlot={
                fullLead ? (
                  <Link href={`/leads/${leadId}`} className="block text-xs text-primary hover:underline">
                    View student record →
                  </Link>
                ) : undefined
              }
            />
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
                <p className={`${SECTION_HEADING} mb-2.5`}>Created By</p>
                <div className="flex items-start gap-2.5">
                  <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
                    <UserPlusIcon className="h-4 w-4" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-foreground truncate">
                      {createdByName ?? createdByEmail}
                    </p>
                    {createdByName && createdByEmail && (
                      <p className="text-xs text-muted-foreground truncate">{createdByEmail}</p>
                    )}
                  </div>
                </div>
              </CardContent>
            </Card>
          ) : (
            <p className="flex items-baseline gap-2 px-1 text-xs text-muted-foreground">
              <span className="font-semibold uppercase tracking-wide">Created By</span>
              <span>—</span>
            </p>
          )}

          {/* Notes: compact line when empty (and not editing) */}
          {editing || application.notes ? (
            <Card className={CARD_CLASS}>
              <CardContent className="p-4">
                <p className={`${SECTION_HEADING} mb-2.5`}>Notes</p>
                {editing ? (
                  <Textarea
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Internal notes..."
                    rows={3}
                  />
                ) : (
                  <p className="text-sm text-muted-foreground whitespace-pre-wrap">{application.notes}</p>
                )}
              </CardContent>
            </Card>
          ) : (
            <p className="flex items-baseline gap-2 px-1 text-xs text-muted-foreground">
              <span className="font-semibold uppercase tracking-wide">Notes</span>
              <span>—</span>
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
                    <h1 className="line-clamp-2 min-w-0 text-lg font-bold leading-tight" title={application.university_name}>{application.university_name}</h1>
                  </div>
                  <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground" title={application.program_name}>{application.program_name}</p>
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
              {/* University */}
              <div className="col-span-2 space-y-1">
                <Label className="text-xs text-muted-foreground">University</Label>
                {editing ? (
                  <AutocompleteInput
                    value={universityName}
                    onChange={setUniversityName}
                    suggestions={collegeSuggestions}
                    placeholder="e.g. University of Melbourne"
                    onCreateNew={handleCreateCollege}
                    createLabel="university"
                    skipConfirm
                  />
                ) : (
                  <p className="text-sm">{application.university_name}</p>
                )}
              </div>

              {/* Program */}
              <div className="col-span-2 space-y-1">
                <Label className="text-xs text-muted-foreground">Program</Label>
                {editing ? (
                  <Input value={programName} onChange={(e) => setProgramName(e.target.value)} />
                ) : (
                  <p className="text-sm">{application.program_name}</p>
                )}
              </div>

              {/* Country */}
              <div className={`space-y-1${editing ? " col-span-2" : ""}`}>
                {editing ? (
                  <DestinationsMultiSelect
                    selected={countries}
                    onChange={setCountries}
                    options={countryOptions}
                    label="Destination"
                    optional={false}
                  />
                ) : (
                  <>
                    <Label className="text-xs text-muted-foreground">Destination</Label>
                    <p className="text-sm">
                      {application.countries && application.countries.length > 0
                        ? normalizeDestinations(application.countries).join(", ")
                        : "—"}
                    </p>
                  </>
                )}
              </div>

              {/* Intake */}
              <div className="col-span-2 space-y-1">
                <Label className="text-xs text-muted-foreground">Intake</Label>
                {editing ? (
                  <div className="grid grid-cols-2 gap-2">
                    <Select
                      value={intakeMonth || "__none__"}
                      onValueChange={(v) => { setIntakeMonth(v === "__none__" ? "" : v); setIntakeTouched(true); }}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Month" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__">None</SelectItem>
                        {intakeMonths.map((m) => (
                          <SelectItem key={m} value={m}>{m}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Select
                      value={intakeYear || "__none__"}
                      onValueChange={(v) => { setIntakeYear(v === "__none__" ? "" : v); setIntakeTouched(true); }}
                    >
                      <SelectTrigger>
                        <SelectValue placeholder="Year" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__">None</SelectItem>
                        {yearOptions.map((y) => (
                          <SelectItem key={y} value={y}>{y}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                ) : (
                  <p className="text-sm">{application.intake_term ?? "—"}</p>
                )}
              </div>

              {/* Degree Level */}
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Degree Level</Label>
                {editing ? (
                  <Select value={degreeLevel || "__none__"} onValueChange={setDegreeLevel}>
                    <SelectTrigger>
                      <SelectValue placeholder="Select level" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">Select level</SelectItem>
                      {studyLevels.map((lvl) => (
                        <SelectItem key={lvl} value={lvl}>{lvl}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <p className="text-sm">{normalizeDegreeLevel(application.degree_level) ?? "—"}</p>
                )}
              </div>

              {/* Field of Study */}
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Field of Study</Label>
                {editing ? (
                  <Select value={fieldOfStudy || "__none__"} onValueChange={setFieldOfStudy}>
                    <SelectTrigger>
                      <SelectValue placeholder="Select field" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="__none__">Select field</SelectItem>
                      {fieldsOfStudy.map((f) => (
                        <SelectItem key={f} value={f}>{f}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                ) : (
                  <p className="text-sm">{normalizeFieldOfStudy(application.field_of_study) ?? "—"}</p>
                )}
              </div>

              {/* Deadline */}
              <div className="space-y-1">
                <Label className="text-xs text-muted-foreground">Deadline</Label>
                {editing ? (
                  <Input type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
                ) : (
                  <p className="text-sm">{formatDate(application.application_deadline)}</p>
                )}
              </div>

              {/* Offer Type */}
              {(showOfferType || editing) && (
                <div className={showOfferType && editing ? "col-span-2 rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-2" : `space-y-1${editing ? " col-span-2" : ""}`}>
                  <Label className={`text-xs ${showOfferType && editing ? "text-amber-800 font-semibold" : "text-muted-foreground"}`}>
                    Offer Type
                  </Label>
                  {editing ? (
                    <>
                      <Select
                        value={offerType}
                        onValueChange={(v) => setOfferType(v as "" | "conditional" | "unconditional")}
                      >
                        <SelectTrigger className="bg-white dark:bg-background">
                          <SelectValue placeholder="Select offer type" />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="conditional">Conditional Offer</SelectItem>
                          <SelectItem value="unconditional">Unconditional Offer</SelectItem>
                        </SelectContent>
                      </Select>
                      {offerType && (
                        <div className="space-y-1 mt-2">
                          <Label className="text-xs text-muted-foreground">Offer Letter URL</Label>
                          <Input
                            type="url"
                            value={offerLetterUrl}
                            onChange={(e) => setOfferLetterUrl(e.target.value)}
                            placeholder="https://..."
                            className="bg-white dark:bg-background"
                          />
                        </div>
                      )}
                    </>
                  ) : (
                    <p className="text-sm capitalize">{application.offer_type ?? "—"}</p>
                  )}
                </div>
              )}
              </div>
            </CardContent>
          </Card>

          {/* Agent & Dates: its own card (same card style as the lead page's right rail) */}
          <Card className={CARD_CLASS}>
            <CardContent className="p-4">
              <div className="space-y-3">
                <p className={SECTION_HEADING}>Agent &amp; Dates</p>

                <div className="space-y-1">
                  <Label className="text-xs text-muted-foreground">Agent</Label>
                  {editing ? (
                    <Select value={agentId || "__none__"} onValueChange={(v) => setAgentId(v === "__none__" ? "" : v)}>
                      <SelectTrigger>
                        <SelectValue placeholder="None" />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="__none__">None</SelectItem>
                        {agents.map((a) => (
                          <SelectItem key={a.id} value={a.id}>
                            {a.name}
                            <span className="ml-1 text-xs text-muted-foreground">
                              ({a.agent_type === "super_agent" ? "Super-Agent" : "Agent"})
                            </span>
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  ) : (
                    <p className="text-sm">
                      {application.agent_id
                        ? (agents.find((a) => a.id === application.agent_id)?.name ?? "—")
                        : "—"}
                    </p>
                  )}
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">Applied Date</Label>
                    {editing ? (
                      <Input type="date" value={appliedDate} onChange={(e) => setAppliedDate(e.target.value)} />
                    ) : (
                      <p className="text-sm">{formatDate(application.applied_date ?? null)}</p>
                    )}
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs text-muted-foreground">Intake / Start</Label>
                    {editing ? (
                      <Input type="date" value={intakeStartDate} onChange={(e) => setIntakeStartDate(e.target.value)} />
                    ) : (
                      <p className="text-sm">{formatDate(application.intake_start_date ?? null)}</p>
                    )}
                  </div>
                </div>
              </div>
            </CardContent>
          </Card>

          {fullLead && (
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
          )}
        </aside>
      </div>

      {/* Delete dialog */}
      <Dialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete application?</DialogTitle>
            <DialogDescription>
              This will permanently delete the application for{" "}
              <strong>{application.university_name}</strong>. This action cannot be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteOpen(false)} disabled={deleting}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={handleDelete} disabled={deleting}>
              {deleting && <CircleNotchIcon className="h-4 w-4 mr-2 animate-spin" />}
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AddUniversityWithProgramsDialog
        open={addUniversityDialogOpen}
        onOpenChange={setAddUniversityDialogOpen}
        initialName={pendingUniversityName}
        countries={countryOptions}
        createPartnerCollege={createPartnerCollege}
        createProgram={createProgram}
        fetchDistinctProgramNames={fetchDistinctProgramNames}
        onCreated={({ university, programs }) => {
          setUniversityName(university.name);
          if (programs.length === 1) setProgramName(programs[0].name);
        }}
      />
    </div>
  );
}
