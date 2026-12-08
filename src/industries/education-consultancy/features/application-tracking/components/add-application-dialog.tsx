"use client";

import { useState, useEffect, useCallback } from "react";
import { CircleNotchIcon, MagnifyingGlassIcon } from "@/components/icons";
import { profileIncompleteNotice } from "@/lib/blocking-notice";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useChangeSnapshot, useDiscardGuard } from "@/components/ui/discard-guard";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogKeyHint, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AutocompleteInput } from "./autocomplete-input";
import { AddUniversityWithProgramsDialog } from "./add-university-with-programs-dialog";
import { useApplicationReferenceData, getCollegeSuggestions } from "../hooks/use-application-reference-data";
import { findCollegeId, programSuggestionGroups } from "../lib/program-suggestions";
import { useEduTaxonomy } from "@/hooks/use-edu-taxonomy";
import { useApplicationStatusOptions } from "../hooks/use-application-status-options";
import { useBlockingNotice } from "@/components/dashboard/blocking-notice";
import { DestinationsMultiSelect } from "@/components/dashboard/destinations-multi-select";
import { countryOptionsForLead } from "@/lib/leads/destination-normalize";
import type { ApplicationStage, Lead } from "@/types/database";

interface AddApplicationDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /**
   * The student the application is for (lead page). When it is missing (the Applications page) the dialog shows a
   * "Student" search at the top, and Save stays disabled until one is picked (EDGEX-203; this replaced the side sheet).
   */
  leadId?: string;
  stages: ApplicationStage[];
  /** Called after every saved application (so the list refreshes); the dialog closes itself unless "Add another" is on. */
  onSaved: () => void;
  /** Shown under the title ("for Aarav Shrestha"). */
  leadName?: string;
  /** Picker mode only: permission to add applications; without it nothing renders (as the old sheet did). */
  canManageApplications?: boolean;
  /** Preselects this status when the dialog opens (the board column "+"). Ignored if it is not in the list shown. */
  initialStageId?: string | null;
  /**
   * EDGEX-183 (picker mode): the viewer's role is exactly "owner". Owners skip the consent + profile pre-checks (no pop-up,
   * no banners, Save never disabled by them). Everyone else is unchanged.
   */
  isOwner?: boolean;
}

interface LeadOption {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
}

/**
 * Add an application to a lead — a Dialogs v1 form dialog (was a side sheet; EDGEX-154). Same fields, same API call.
 * "Add another" keeps the dialog open and clears the form after each save.
 */
export function AddApplicationDialog({
  open,
  onOpenChange,
  leadId,
  stages,
  onSaved,
  leadName,
  canManageApplications = true,
  initialStageId,
  isOwner = false,
}: AddApplicationDialogProps) {
  // Picker mode = no leadId: the Applications page, where the student is chosen here.
  const pickMode = !leadId;
  const [addAnother, setAddAnother] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [universityName, setUniversityName] = useState("");
  const [universityId, setUniversityId] = useState<string | null>(null);
  const [addUniversityDialogOpen, setAddUniversityDialogOpen] = useState(false);
  const [pendingUniversityName, setPendingUniversityName] = useState("");
  const [programName, setProgramName] = useState("");
  const [intakeMonth, setIntakeMonth] = useState("");
  const [intakeYear, setIntakeYear] = useState("");
  const [countries, setCountries] = useState<string[]>([]);
  const [degreeLevel, setDegreeLevel] = useState("");
  const [fieldOfStudy, setFieldOfStudy] = useState("");
  const [stageId, setStageId] = useState("");
  const [deadline, setDeadline] = useState("");
  const [agentId, setAgentId] = useState("");
  const [appliedDate, setAppliedDate] = useState("");
  const [intakeStartDate, setIntakeStartDate] = useState("");
  const [leadDestinations, setLeadDestinations] = useState<string[]>([]);
  const {
    agents, partnerColleges, countries: countryOptions, intakeMonths, intakeYears,
    createPartnerCollege, programsByUniversity, fetchPrograms, createProgram, fetchDistinctProgramNames,
  } = useApplicationReferenceData(open);
  const { studyLevels, fieldsOfStudy } = useEduTaxonomy();
  const { notify, showNotice, noticeDialog } = useBlockingNotice();
  const [leadSearch, setLeadSearch] = useState("");
  const [leadOptions, setLeadOptions] = useState<LeadOption[]>([]);
  const [leadSearching, setLeadSearching] = useState(false);
  const [selectedLead, setSelectedLead] = useState<LeadOption | null>(null);
  const [programSuggestions, setProgramSuggestions] = useState<string[]>([]);
  const [consentBlocked, setConsentBlocked] = useState(false);
  const [profileMissing, setProfileMissing] = useState<string[]>([]);

  // Fetch the lead's destinations when the sheet opens
  useEffect(() => {
    if (!open || !leadId) return;
    fetch(`/api/v1/leads/${leadId}`)
      .then((r) => r.json())
      .then((j) => {
        const lead = j.data as Lead;
        setLeadDestinations(lead.destinations ?? []);
      })
      .catch(() => {});
  }, [open, leadId]);

  // Colleges tagged to any of the selected countries (+ untagged) rank first;
  // every college stays selectable so the autocomplete's dedupe check never
  // misses one — see getCollegeSuggestions().
  const collegeSuggestions = getCollegeSuggestions(partnerColleges, countries);

  // Status list: only the statuses of the pipeline that matches the selected Destination (see the hook),
  // so a name is never listed once per country and a status can never belong to a different pipeline.
  const { stages: statusStages, loading: statusLoading } = useApplicationStatusOptions(countries[0], open, stages);
  const defaultStage = statusStages.find((s) => s.is_default) ?? statusStages[0];
  // Never submit a status that is not in the list shown (e.g. left over from a previous destination).
  const selectedStageId = statusStages.some((s) => s.id === stageId) ? stageId : (defaultStage?.id ?? "");
  const presetStageId = initialStageId && statusStages.some((s) => s.id === initialStageId) ? initialStageId : null;

  // EDGEX-224: bumped on every reset, so the fresh form (after close or "Add another") is the starting point for "changed".
  const [fillCount, setFillCount] = useState(0);

  function resetForm() {
    setFillCount((n) => n + 1);
    setUniversityName("");
    setUniversityId(null);
    setAddUniversityDialogOpen(false);
    setPendingUniversityName("");
    setProgramName("");
    setIntakeMonth("");
    setIntakeYear("");
    setCountries([]);
    setDegreeLevel("");
    setFieldOfStudy("");
    setDeadline("");
    setAgentId("");
    setAppliedDate("");
    setIntakeStartDate("");
  }

  useEffect(() => {
    if (!open) {
      resetForm();
      setLeadDestinations([]);
      setAddAnother(false);
      setLeadSearch("");
      setLeadOptions([]);
      setSelectedLead(null);
      setConsentBlocked(false);
    }
    if (open) setStageId(presetStageId ?? defaultStage?.id ?? "");
  }, [open, defaultStage?.id, presetStageId]);

  // Picker mode: program suggestions also come from real past applications (university/program pairs), used when the
  // typed university is not in the catalog. (Moved from the old side sheet.)
  useEffect(() => {
    if (!open || !pickMode) return;
    fetch("/api/v1/applications/suggestions")
      .then((r) => r.ok ? r.json() : null)
      .then((j) => { if (j?.data) setProgramSuggestions(j.data.programs ?? []); })
      .catch(() => {});
  }, [open, pickMode]);

  // Picker mode: check consent status when a student is picked.
  useEffect(() => {
    if (!selectedLead || isOwner) { setConsentBlocked(false); return; }
    fetch(`/api/v1/leads/${selectedLead.id}/consent`)
      .then((r) => r.ok ? r.json() : null)
      .then((j) => {
        if (!j?.data) return;
        const { consent_enabled, status } = j.data as { consent_enabled: boolean; status: string };
        setConsentBlocked(consent_enabled && status !== "signed");
      })
      .catch(() => {});
  }, [selectedLead, isOwner]);

  // Picker mode: check the student's profile as soon as one is picked, BEFORE the form is filled, and show the big pop-up
  // if something is missing. If the check can't run the form stays usable: the create API still enforces the rule.
  const checkProfile = useCallback(async (id: string) => {
    try {
      const res = await fetch(`/api/v1/leads/${id}/profile-completeness`);
      if (!res.ok) { setProfileMissing([]); return; }
      const { data } = await res.json();
      const missing: string[] = data && data.complete === false ? (data.missing ?? []) : [];
      setProfileMissing(missing);
      if (missing.length > 0) showNotice(profileIncompleteNotice(missing));
    } catch {
      setProfileMissing([]);
    }
  }, [showNotice]);

  useEffect(() => {
    if (!selectedLead || isOwner) { setProfileMissing([]); return; }
    void checkProfile(selectedLead.id);
  }, [selectedLead, checkProfile, isOwner]);

  // Picker mode: debounced student search.
  useEffect(() => {
    if (!open || !pickMode || leadSearch.length < 2) { setLeadOptions([]); return; }
    const timer = setTimeout(async () => {
      setLeadSearching(true);
      try {
        const res = await fetch(`/api/v1/leads?search=${encodeURIComponent(leadSearch)}&pageSize=10`);
        if (!res.ok) return;
        const { data } = await res.json();
        setLeadOptions(data ?? []);
      } catch {
        // ignore
      } finally {
        setLeadSearching(false);
      }
    }, 300);
    return () => clearTimeout(timer);
  }, [open, pickMode, leadSearch]);

  // Resolve the typed/selected University name to its catalog id — covers both
  // picking an existing suggestion and a just-created college (handleCreateCollege
  // also sets this directly). Unresolved (legacy free-typed name not in the
  // catalog) stays null — Program then falls back to free text, no catalog filter.
  useEffect(() => {
    const trimmed = universityName.trim().toLowerCase();
    if (!trimmed) { setUniversityId(null); return; }
    setUniversityId(findCollegeId(trimmed, partnerColleges));
  }, [universityName, partnerColleges]);

  useEffect(() => {
    if (universityId) fetchPrograms(universityId);
    // fetchPrograms reads a module-level cache; omitting it (a new closure each
    // render) avoids refiring this effect every render — depending on universityId
    // alone is enough since a cache hit inside fetchPrograms makes repeats cheap.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [universityId]);

  // Empty until a university is chosen; catalog programs of that university once the name resolves to an id.
  // No applications-history dataset exists on this sheet, so an unresolved (legacy free-typed) university
  // falls back to free text (picker mode: programs from past applications) — never blocks entry.
  // Same rule as Edit application (EDGEX-228, lib/program-suggestions.ts).
  const programGroups = programSuggestionGroups({
    universityName,
    universityId,
    programsByUniversity,
    otherPrograms: universityId ? [] : pickMode ? programSuggestions : [],
  });

  async function handleCreateCollege(name: string) {
    setPendingUniversityName(name);
    setAddUniversityDialogOpen(true);
  }

  async function handleCreateProgram(name: string) {
    if (!universityId) {
      // Legacy/free-typed university not in the catalog — accept the free-text
      // program as-is rather than blocking.
      setProgramName(name);
      return;
    }
    const created = await createProgram(universityId, name);
    if (created) setProgramName(created.name);
  }

  // Country options: if lead has declared destinations, restrict to those (matched ignoring case — a lead saved with
  // "uk" matches the catalog's "UK"); otherwise — or when none of them match the catalog — the full tenant catalog,
  // so the required Destination field can never be an empty list (client report, Nov 2026).
  // Picker mode (no single lead): the full catalog, as the old sheet did.
  const availableCountryOptions = pickMode ? countryOptions : countryOptionsForLead(leadDestinations, countryOptions);

  async function handleSubmit(e?: React.FormEvent) {
    e?.preventDefault();
    if (submitting) return;
    if (pickMode && !selectedLead) { toast.error("Select a student first"); return; }
    if (!universityName.trim() || !programName.trim()) {
      toast.error("University and program name are required");
      return;
    }
    setSubmitting(true);
    try {
      const body: Record<string, unknown> = {
        ...(pickMode ? { lead_id: selectedLead!.id } : {}),
        university_name: universityName.trim(),
        program_name: programName.trim(),
      };
      if (selectedStageId) body.stage_id = selectedStageId;
      const intakeTerm = [intakeMonth, intakeYear].filter(Boolean).join(" ");
      if (intakeTerm) body.intake_term = intakeTerm;
      if (countries.length > 0) body.countries = countries;
      if (degreeLevel && degreeLevel !== "__none__") body.degree_level = degreeLevel;
      if (fieldOfStudy && fieldOfStudy !== "__none__") body.field_of_study = fieldOfStudy;
      if (deadline) body.application_deadline = deadline;
      if (agentId && agentId !== "__none__") body.agent_id = agentId;
      if (appliedDate) body.applied_date = appliedDate;
      if (intakeStartDate) body.intake_start_date = intakeStartDate;

      const res = await fetch(pickMode ? "/api/v1/applications" : `/api/v1/leads/${leadId}/applications`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        // Rule-blocking errors (profile incomplete, consent required, ...) become a big pop-up; anything else a toast.
        const { error } = await res.json().catch(() => ({ error: null }));
        notify(error, "Failed to create application");
        return;
      }

      toast.success(pickMode ? "Application created" : "Application added");
      onSaved();
      if (addAnother) resetForm();
      else onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't add application. Try again.");
    } finally {
      setSubmitting(false);
    }
  }

  const canSubmit = !submitting && !!universityName.trim() && !!programName.trim()
    && (!pickMode || (!!selectedLead && !consentBlocked && profileMissing.length === 0));

  // EDGEX-224: closing with typed values asks "Discard your changes?". The status counts only when someone picked one other
  // than the default (the default arrives after opening and moves with the destination).
  const autoStageId = presetStageId ?? defaultStage?.id ?? "";
  const { isDirty } = useChangeSnapshot(
    {
      universityName, programName, intakeMonth, intakeYear, countries, degreeLevel, fieldOfStudy, deadline, agentId, appliedDate,
      intakeStartDate, leadSearch, student: selectedLead?.id ?? "", stage: selectedStageId !== autoStageId ? selectedStageId : "",
    },
    `${open}:${fillCount}`,
  );
  const guard = useDiscardGuard({ isDirty, onClose: () => onOpenChange(false), onOpen: () => onOpenChange(true) });

  if (pickMode && !canManageApplications) return null;

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!submitting) guard.onOpenChange(next); }}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>Add application</DialogTitle>
          <DialogDescription>
            {pickMode
              ? (selectedLead ? `For ${[selectedLead.first_name, selectedLead.last_name].filter(Boolean).join(" ")}` : "Pick the student, then add their university application.")
              : (leadName ? `For ${leadName}` : "Track a new university application for this student.")}
          </DialogDescription>
        </DialogHeader>

        <form
          id="add-application-form"
          onSubmit={handleSubmit}
          onKeyDown={(e) => { if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && canSubmit) { e.preventDefault(); void handleSubmit(); } }}
          className="space-y-3"
        >
          {pickMode && (
            <div className="space-y-1.5">
              <Label>
                Student <span className="text-destructive">*</span>
              </Label>
              {selectedLead ? (
                <div className="flex items-center gap-2 rounded-md border bg-muted/30 p-2">
                  <span className="flex-1 text-sm">
                    {[selectedLead.first_name, selectedLead.last_name].filter(Boolean).join(" ")}
                    {selectedLead.email && <span className="ml-1 text-xs text-muted-foreground">({selectedLead.email})</span>}
                  </span>
                  <button
                    type="button"
                    className="text-xs text-muted-foreground hover:text-foreground"
                    onClick={() => { setSelectedLead(null); setLeadSearch(""); }}
                  >
                    Change
                  </button>
                </div>
              ) : (
                <div className="relative">
                  <MagnifyingGlassIcon className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    value={leadSearch}
                    onChange={(e) => setLeadSearch(e.target.value)}
                    placeholder="Search by name or email..."
                    className="pl-8!"
                  />
                  {leadSearch.length >= 2 && (
                    <div className="absolute z-10 mt-1 max-h-48 w-full overflow-y-auto rounded-md border bg-card shadow-lg">
                      {leadSearching && (
                        <div className="flex items-center justify-center py-4">
                          <CircleNotchIcon className="h-4 w-4 animate-spin text-muted-foreground" />
                        </div>
                      )}
                      {!leadSearching && leadOptions.length === 0 && (
                        <div className="px-3 py-2 text-sm text-muted-foreground">No students found</div>
                      )}
                      {!leadSearching && leadOptions.map((lead) => (
                        <button
                          key={lead.id}
                          type="button"
                          onClick={() => { setSelectedLead(lead); setLeadSearch(""); setLeadOptions([]); }}
                          className="w-full px-3 py-2 text-left text-sm transition-colors hover:bg-muted"
                        >
                          {[lead.first_name, lead.last_name].filter(Boolean).join(" ")}
                          {lead.email && <span className="ml-1 text-xs text-muted-foreground">({lead.email})</span>}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          <DestinationsMultiSelect
            selected={countries}
            onChange={setCountries}
            options={availableCountryOptions}
            label="Destination"
            optional={false}
          />

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="app-university">
                University <span className="text-destructive">*</span>
              </Label>
              <AutocompleteInput
                id="app-university"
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
              <Label htmlFor="app-program">
                Program <span className="text-destructive">*</span>
              </Label>
              <AutocompleteInput
                id="app-program"
                value={programName}
                onChange={setProgramName}
                groups={programGroups}
                placeholder={!universityName.trim() ? "Select a university first" : "e.g. Master of Computer Science"}
                onCreateNew={handleCreateProgram}
                createLabel="program"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Interested degree level</Label>
              <Select value={degreeLevel} onValueChange={setDegreeLevel}>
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
            </div>
            <div className="space-y-1.5">
              <Label>Field of study</Label>
              <Select value={fieldOfStudy} onValueChange={setFieldOfStudy}>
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
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label>Intake term</Label>
              <div className="grid grid-cols-2 gap-2">
                <Select value={intakeMonth} onValueChange={setIntakeMonth}>
                  <SelectTrigger>
                    <SelectValue placeholder="Month" />
                  </SelectTrigger>
                  <SelectContent>
                    {intakeMonths.map((m) => (
                      <SelectItem key={m} value={m}>{m}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Select value={intakeYear} onValueChange={setIntakeYear}>
                  <SelectTrigger>
                    <SelectValue placeholder="Year" />
                  </SelectTrigger>
                  <SelectContent>
                    {intakeYears.map((y) => (
                      <SelectItem key={y} value={y}>{y}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1.5">
              <Label>Status</Label>
              <Select value={selectedStageId} onValueChange={setStageId} disabled={statusLoading}>
                <SelectTrigger>
                  <SelectValue placeholder="Select status" />
                </SelectTrigger>
                <SelectContent>
                  {statusStages.map((s) => (
                    <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="app-deadline">Application deadline</Label>
              <Input id="app-deadline" type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label>Agent</Label>
              <Select value={agentId} onValueChange={setAgentId}>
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

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="app-applied-date">Applied date</Label>
              <Input id="app-applied-date" type="date" value={appliedDate} onChange={(e) => setAppliedDate(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="app-intake-start">Intake / start date</Label>
              <Input id="app-intake-start" type="date" value={intakeStartDate} onChange={(e) => setIntakeStartDate(e.target.value)} />
            </div>
          </div>
        </form>

        {pickMode && profileMissing.length > 0 && selectedLead && (
          <p className="w-full rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700">
            This student&apos;s profile is incomplete. Missing: {profileMissing.join(", ")}.{" "}
            <button type="button" className="font-medium underline" onClick={() => void checkProfile(selectedLead.id)}>
              Check again
            </button>
          </p>
        )}
        {pickMode && consentBlocked && selectedLead && (
          <p className="w-full rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-700">
            This student must sign consent first.{" "}
            <a href={`/leads/${selectedLead.id}`} className="font-medium underline" target="_blank" rel="noopener noreferrer">
              Manage consent
            </a>
          </p>
        )}

        <DialogFooter>
          <label className="mr-auto inline-flex cursor-pointer items-center gap-2 text-[13px] text-ds-muted">
            <button
              type="button" role="switch" aria-checked={addAnother} aria-label="Add another"
              onClick={() => setAddAnother((v) => !v)}
              className={`relative h-4 w-7 shrink-0 rounded-[8px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ds-accent/40 ${addAnother ? "bg-ds-accent" : "bg-[#d0d3d7]"}`}
            >
              <span className={`absolute top-[2px] size-3 rounded-[6px] bg-white transition-all ${addAnother ? "left-[14px]" : "left-[2px]"}`} />
            </button>
            Add another
          </label>
          <Button variant="outline" type="button" onClick={() => void guard.requestClose()} disabled={submitting}>Cancel</Button>
          <Button type="submit" form="add-application-form" disabled={!canSubmit}>
            {submitting && <CircleNotchIcon className="h-4 w-4 animate-spin" />}
            Add application <DialogKeyHint>⌘↵</DialogKeyHint>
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
          setUniversityId(university.id);
          if (programs.length === 1) setProgramName(programs[0].name);
        }}
      />

      {noticeDialog}
      {guard.dialog}
    </Dialog>
  );
}
