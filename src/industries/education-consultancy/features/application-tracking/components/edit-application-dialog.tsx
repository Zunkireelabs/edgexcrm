"use client";

import { useState, useEffect } from "react";
import { CircleNotchIcon } from "@/components/icons";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useChangeSnapshot, useDiscardGuard } from "@/components/ui/discard-guard";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogKeyHint, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { DestinationsMultiSelect } from "@/components/dashboard/destinations-multi-select";
import { AutocompleteInput } from "./autocomplete-input";
import { AddUniversityWithProgramsDialog } from "./add-university-with-programs-dialog";
import { getCollegeSuggestions, useApplicationReferenceData } from "../hooks/use-application-reference-data";
import { findCollegeId, programSuggestionGroups } from "../lib/program-suggestions";
import type { Application } from "@/types/database";
import type { RequirementField } from "../lib/stage-requirements";

type ReferenceData = ReturnType<typeof useApplicationReferenceData>;

// EDGEX-270: where an "Add" link in the Stage card's checklist lands (element ids in the form below).
const FOCUS_ID: Record<RequirementField, string> = {
  intake_term: "edit-app-intake-month", degree_level: "edit-app-degree", field_of_study: "edit-app-field",
  application_fee_paid: "edit-app-fee-paid", offer_letter_url: "edit-app-offer-url", tuition_fee: "edit-app-tuition",
  deposit_paid: "edit-app-deposit",
};

// Settings-managed lookup values (intake month/year names) are admin-editable
// free text, not developer-controlled constants — they must be escaped
// before being interpolated into a RegExp pattern, or a name containing a
// metacharacter (e.g. "*Fall*") throws SyntaxError at match time.
function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

interface EditApplicationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  application: Application;
  /** EDGEX-270: open scrolled to and focused on this field (an "Add" link in the checklist). */
  focusField?: RequirementField | null;
  /** Shown under the title ("for Asha Karki"). */
  studentName?: string;
  /** Called with the saved application; the dialog closes itself and toasts. */
  onSaved: (updated: Application) => void;
  // Option lists come from the page (already loaded there; never loaded a second time here).
  agents: ReferenceData["agents"];
  partnerColleges: ReferenceData["partnerColleges"];
  countryOptions: ReferenceData["countries"];
  intakeMonths: string[];
  intakeYears: string[];
  studyLevels: string[];
  fieldsOfStudy: string[];
  createPartnerCollege: ReferenceData["createPartnerCollege"];
  createProgram: ReferenceData["createProgram"];
  fetchDistinctProgramNames: ReferenceData["fetchDistinctProgramNames"];
}

/**
 * Edit an application — a Dialogs v1 form dialog that looks like AddApplicationDialog (EDGEX-192). It replaces the old
 * inline edit mode of the application detail page: the prefill (was startEdit) and the save (was saveEdit) moved here
 * with every guard unchanged — same required checks, same legacy-intake handling, same PATCH body.
 */
export function EditApplicationDialog({
  open,
  onOpenChange,
  application,
  focusField = null,
  studentName,
  onSaved,
  agents,
  partnerColleges,
  countryOptions,
  intakeMonths,
  intakeYears,
  studyLevels,
  fieldsOfStudy,
  createPartnerCollege,
  createProgram,
  fetchDistinctProgramNames,
}: EditApplicationDialogProps) {
  const [saving, setSaving] = useState(false);
  const [universityName, setUniversityName] = useState("");
  const [programName, setProgramName] = useState("");
  const [intakeMonth, setIntakeMonth] = useState("");
  const [intakeYear, setIntakeYear] = useState("");
  // True only once the admin actually changes one of the Month/Year dropdowns
  // during this edit session. Guards against handleSubmit() silently overwriting
  // a legacy free-text intake_term (e.g. "Sep 2026", an Excel date serial)
  // that the dropdown pre-fill couldn't cleanly parse back — see the prefill effect.
  const [intakeTouched, setIntakeTouched] = useState(false);
  // True when the original intake_term had real content but the prefill
  // couldn't confidently parse BOTH Month and Year out of it (e.g. "Sep 2026"
  // — abbreviated month, only the year matches). In this case touching just
  // one dropdown must not be allowed to synthesize a value that silently
  // drops the half that never made it into the UI — see handleSubmit().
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
  const [offerLetterUrl, setOfferLetterUrl] = useState("");
  // EDGEX-270: the money / progress facts the stage checklist reads. Yes/No as text so a Select can hold them.
  const [feePaid, setFeePaid] = useState<"yes" | "no">("no");
  const [tuition, setTuition] = useState("");
  const [depositPaid, setDepositPaid] = useState<"yes" | "no">("no");

  const [deadline, setDeadline] = useState("");
  const [notes, setNotes] = useState("");
  const [agentId, setAgentId] = useState("");
  const [addUniversityDialogOpen, setAddUniversityDialogOpen] = useState(false);
  const [pendingUniversityName, setPendingUniversityName] = useState("");

  // EDGEX-224: bumped by the prefill below, so the application's saved values are the starting point for "changed".
  const [fillCount, setFillCount] = useState(0);

  // Prefill each time the dialog opens (this is the old startEdit()). Deliberately keyed on `open` only, so a late
  // reference-data load never wipes what the admin has already typed.
  useEffect(() => {
    if (!open) return;
    setFillCount((n) => n + 1);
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
    // and inject it as an extra Year option (see yearOptions below) rather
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
    setOfferLetterUrl(application.offer_letter_url ?? "");
    setFeePaid(application.application_fee_paid ? "yes" : "no");
    setTuition(application.tuition_fee == null ? "" : String(application.tuition_fee));
    setDepositPaid(application.deposit_paid ? "yes" : "no");
    setNotes(application.notes ?? "");
    setAgentId(application.agent_id ?? "");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // EDGEX-270: land on the field an "Add" link named, once the form is on screen.
  useEffect(() => {
    if (!open || !focusField) return;
    const t = setTimeout(() => {
      const el = document.getElementById(FOCUS_ID[focusField]);
      el?.scrollIntoView?.({ block: "center" });
      el?.focus();
    }, 50);
    return () => clearTimeout(t);
  }, [open, focusField]);

  // Colleges tagged to any of the selected countries (+ untagged) rank first;
  // every college stays selectable so the autocomplete's dedupe check never
  // misses one — see getCollegeSuggestions().
  const collegeSuggestions = getCollegeSuggestions(partnerColleges, countries);

  // EDGEX-228: Program suggests like Add application (lib/program-suggestions.ts): the chosen university's
  // catalog programs first, then every other catalog program. The page passes no programs list, so the
  // shared hook supplies it; its module cache means the page's reference lists are not fetched again.
  const { programsByUniversity, fetchPrograms } = useApplicationReferenceData(open);
  const universityId = findCollegeId(universityName, partnerColleges);
  useEffect(() => {
    if (open && universityId) fetchPrograms(universityId);
    // fetchPrograms is a new closure each render and reads a module cache; universityId is the trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, universityId]);
  const [catalogPrograms, setCatalogPrograms] = useState<string[]>([]);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    Promise.resolve(fetchDistinctProgramNames())
      .then((names) => { if (!cancelled) setCatalogPrograms(names ?? []); })
      .catch(() => {});
    return () => { cancelled = true; };
    // The page hands a new fetchDistinctProgramNames each render; refetching on that would loop. Once per open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const programGroups = programSuggestionGroups({ universityName, universityId, programsByUniversity, otherPrograms: catalogPrograms });

  // Settings' normal rolling window, plus the current application's own
  // out-of-window legacy year if it has one — so it's an actual selectable
  // option (see intakeYearLegacyOutOfRange above) instead of silently unable
  // to satisfy the save guard.
  const yearOptions =
    intakeYearLegacyOutOfRange && !intakeYears.includes(intakeYearLegacyOutOfRange)
      ? [intakeYearLegacyOutOfRange, ...intakeYears]
      : intakeYears;

  async function handleCreateCollege(name: string) {
    setPendingUniversityName(name);
    setAddUniversityDialogOpen(true);
  }

  async function handleSubmit(e?: React.FormEvent) {
    e?.preventDefault();
    if (saving) return;
    if (!universityName.trim()) { toast.error("University name is required"); return; }
    if (!programName.trim()) { toast.error("Program name is required"); return; }
    if (tuition.trim() !== "" && (!Number.isFinite(Number(tuition)) || Number(tuition) < 0)) { toast.error("Tuition fee must be a number"); return; }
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
      // if it's legacy free text the prefill couldn't cleanly parse back into
      // the dropdowns. Prevents an unrelated field edit (e.g. Deadline) from
      // silently truncating or nulling a real intake date.
      const intakeTermPatch = intakeTouched
        ? [intakeMonth, intakeYear].filter(Boolean).join(" ") || null
        : application.intake_term;

      // EDGEX-230/233: the dialog no longer shows or sends offer_type / applied_date / intake_start_date
      // (the keys are absent, NOT null), so saving never touches what is stored for them.
      const patch: Record<string, unknown> = {
        university_name: universityName.trim(),
        program_name: programName.trim(),
        intake_term: intakeTermPatch,
        countries,
        degree_level: degreeLevel && degreeLevel !== "__none__" ? degreeLevel : null,
        field_of_study: fieldOfStudy && fieldOfStudy !== "__none__" ? fieldOfStudy : null,
        application_deadline: deadline || null,
        offer_letter_url: offerLetterUrl.trim() || null,
        application_fee_paid: feePaid === "yes",
        tuition_fee: tuition.trim() === "" ? null : Number(tuition),
        deposit_paid: depositPaid === "yes",
        notes: notes.trim() || null,
        agent_id: agentId && agentId !== "__none__" ? agentId : null,
      };

      const res = await fetch(`/api/v1/applications/${application.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      if (!res.ok) {
        const { error } = await res.json();
        throw new Error(error?.message ?? "Couldn't save. Try again.");
      }
      const { data } = await res.json();
      toast.success("Application saved");
      onSaved(data as Application);
      onOpenChange(false);
    } catch (err) {
      // Stay open so nothing the admin typed is lost.
      toast.error(err instanceof Error ? err.message : "Couldn't save. Try again.");
    } finally {
      setSaving(false);
    }
  }

  const canSubmit = !saving && !!universityName.trim() && !!programName.trim();

  // EDGEX-224: closing with changed values asks "Discard your changes?"; after a save it closes with no question.
  const { isDirty } = useChangeSnapshot(
    { universityName, programName, intakeMonth, intakeYear, countries, degreeLevel, fieldOfStudy, deadline, offerLetterUrl, feePaid, tuition, depositPaid, notes, agentId },
    `${open}:${application.id}:${fillCount}`,
  );
  const guard = useDiscardGuard({ isDirty, onClose: () => onOpenChange(false), onOpen: () => onOpenChange(true) });

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!saving) guard.onOpenChange(next); }}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>Edit application</DialogTitle>
          <DialogDescription>{studentName ? `For ${studentName}` : "Update this university application."}</DialogDescription>
        </DialogHeader>

        <form
          id="edit-application-form"
          onSubmit={handleSubmit}
          onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && canSubmit) { e.preventDefault(); void handleSubmit(); } }}
          className="space-y-3"
        >
          <DestinationsMultiSelect
            selected={countries}
            onChange={setCountries}
            options={countryOptions}
            label="Destination"
            optional={false}
          />

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="edit-app-university">
                University <span className="text-destructive">*</span>
              </Label>
              <AutocompleteInput
                id="edit-app-university"
                value={universityName}
                onChange={setUniversityName}
                suggestions={collegeSuggestions}
                placeholder="e.g. University of Melbourne"
                onCreateNew={handleCreateCollege}
                createLabel="university"
                skipConfirm
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-app-program">
                Program <span className="text-destructive">*</span>
              </Label>
              <AutocompleteInput
                id="edit-app-program"
                value={programName}
                onChange={setProgramName}
                groups={programGroups}
                placeholder="e.g. Master of Computer Science"
                keepTyped
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Interested degree level</Label>
              <Select value={degreeLevel || "__none__"} onValueChange={setDegreeLevel}>
                <SelectTrigger id="edit-app-degree">
                  <SelectValue placeholder="Select level" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">Select level</SelectItem>
                  {studyLevels.map((lvl) => (
                    <SelectItem key={lvl} value={lvl}>{lvl}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Field of study</Label>
              <Select value={fieldOfStudy || "__none__"} onValueChange={setFieldOfStudy}>
                <SelectTrigger id="edit-app-field">
                  <SelectValue placeholder="Select field" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__none__">Select field</SelectItem>
                  {fieldsOfStudy.map((f) => (
                    <SelectItem key={f} value={f}>{f}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Intake term</Label>
              <div className="grid grid-cols-2 gap-2">
                <Select
                  value={intakeMonth || "__none__"}
                  onValueChange={(v) => { setIntakeMonth(v === "__none__" ? "" : v); setIntakeTouched(true); }}
                >
                  <SelectTrigger id="edit-app-intake-month">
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
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-app-deadline">Application deadline</Label>
              <Input id="edit-app-deadline" type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="edit-app-offer-url">Offer letter URL</Label>
            <Input id="edit-app-offer-url" type="url" value={offerLetterUrl} onChange={(e) => setOfferLetterUrl(e.target.value)} placeholder="https://..." />
          </div>

          {/* EDGEX-270: the facts the Stage card's "still needed" checklist reads. */}
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Fee paid</Label>
              <Select value={feePaid} onValueChange={(v) => setFeePaid(v as "yes" | "no")}>
                <SelectTrigger id="edit-app-fee-paid"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="yes">Yes</SelectItem><SelectItem value="no">No</SelectItem></SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="edit-app-tuition">Tuition fee</Label>
              <Input id="edit-app-tuition" type="number" inputMode="decimal" min={0} value={tuition} onChange={(e) => setTuition(e.target.value)} placeholder="e.g. 12000" />
            </div>
            <div className="space-y-1.5">
              <Label>Deposit paid</Label>
              <Select value={depositPaid} onValueChange={(v) => setDepositPaid(v as "yes" | "no")}>
                <SelectTrigger id="edit-app-deposit"><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="yes">Yes</SelectItem><SelectItem value="no">No</SelectItem></SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Agent</Label>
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
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="edit-app-notes">Notes</Label>
            <Textarea id="edit-app-notes" value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Internal notes..." rows={3} />
          </div>
        </form>

        <DialogFooter>
          <Button variant="outline" type="button" onClick={() => void guard.requestClose()} disabled={saving}>Cancel</Button>
          <Button type="submit" form="edit-application-form" disabled={!canSubmit}>
            {saving && <CircleNotchIcon className="h-4 w-4 animate-spin" />}
            Save changes <DialogKeyHint>⌘↵</DialogKeyHint>
          </Button>
        </DialogFooter>
      </DialogContent>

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
      {guard.dialog}
    </Dialog>
  );
}
