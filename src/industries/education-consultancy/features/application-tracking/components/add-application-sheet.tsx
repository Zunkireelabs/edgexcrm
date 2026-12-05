"use client";

import { useState, useEffect, useCallback } from "react";
import { toast } from "sonner";
import { useBlockingNotice } from "@/components/dashboard/blocking-notice";
import { profileIncompleteNotice } from "@/lib/blocking-notice";
import { CircleNotchIcon, MagnifyingGlassIcon } from "@/components/icons";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
  SheetFooter,
} from "@/components/ui/sheet";
import { Button } from "@/components/ui/button";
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
import { useApplicationStatusOptions } from "../hooks/use-application-status-options";
import { AddUniversityWithProgramsDialog } from "./add-university-with-programs-dialog";
import { useApplicationReferenceData, getCollegeSuggestions } from "../hooks/use-application-reference-data";
import { useEduTaxonomy } from "@/hooks/use-edu-taxonomy";
import { DestinationsMultiSelect } from "@/components/dashboard/destinations-multi-select";
import type { ApplicationStage } from "@/types/database";

interface LeadOption {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
}

interface AddApplicationSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  stages: ApplicationStage[];
  canManageApplications: boolean;
  onSuccess: () => void;
  /** Preselects this stage when the sheet opens (the board column "+"). Ignored if it is not in the status list shown. */
  initialStageId?: string | null;
  /**
   * EDGEX-183: the viewer's role is exactly "owner". Owners skip the consent + profile pre-checks (no pop-up,
   * no banners, Create never disabled by them) — the create API lets them through and leaves an audit note.
   * Everyone else is unchanged. Decide it with `ownerBypassesApplicationGates`' rule (role === "owner").
   */
  isOwner?: boolean;
}

export function AddApplicationSheet({
  open,
  onOpenChange,
  stages,
  canManageApplications,
  onSuccess,
  initialStageId,
  isOwner = false,
}: AddApplicationSheetProps) {

  const [submitting, setSubmitting] = useState(false);
  const [leadSearch, setLeadSearch] = useState("");
  const [leadOptions, setLeadOptions] = useState<LeadOption[]>([]);
  const [leadSearching, setLeadSearching] = useState(false);
  const [selectedLead, setSelectedLead] = useState<LeadOption | null>(null);
  const [universityName, setUniversityName] = useState("");
  const [programName, setProgramName] = useState("");
  const [intakeMonth, setIntakeMonth] = useState("");
  const [intakeYear, setIntakeYear] = useState("");
  const [countries, setCountries] = useState<string[]>([]);
  const [degreeLevel, setDegreeLevel] = useState("");
  const [fieldOfStudy, setFieldOfStudy] = useState("");
  const [stageId, setStageId] = useState("");
  // Status list: only the statuses of the pipeline that matches the selected Destination (see the hook),
  // so a name is never listed once per country and a status can never belong to a different pipeline.
  const { stages: statusStages, loading: statusLoading } = useApplicationStatusOptions(countries[0], open, stages);
  const defaultStage = statusStages.find((s) => s.is_default) ?? statusStages[0];
  // Never submit a status that is not in the list shown (e.g. left over from a previous destination).
  const selectedStageId = statusStages.some((s) => s.id === stageId) ? stageId : (defaultStage?.id ?? "");
  const presetStageId = initialStageId && statusStages.some((s) => s.id === initialStageId) ? initialStageId : null;
  const [deadline, setDeadline] = useState("");
  const [agentId, setAgentId] = useState("");
  const [appliedDate, setAppliedDate] = useState("");
  const [intakeStartDate, setIntakeStartDate] = useState("");
  const [programSuggestions, setProgramSuggestions] = useState<string[]>([]);
  const [consentBlocked, setConsentBlocked] = useState(false);
  const [profileMissing, setProfileMissing] = useState<string[]>([]);
  const { notify, showNotice, noticeDialog } = useBlockingNotice();
  const [universityId, setUniversityId] = useState<string | null>(null);
  const [addUniversityDialogOpen, setAddUniversityDialogOpen] = useState(false);
  const [pendingUniversityName, setPendingUniversityName] = useState("");
  const {
    agents, partnerColleges, countries: countryOptions, intakeMonths, intakeYears,
    createPartnerCollege, programsByUniversity, fetchPrograms, createProgram, fetchDistinctProgramNames,
  } = useApplicationReferenceData(open);
  const { studyLevels, fieldsOfStudy } = useEduTaxonomy();

  // Colleges tagged to any of the selected countries (+ untagged) rank first;
  // every college stays selectable so the autocomplete's dedupe check never
  // misses one — see getCollegeSuggestions().
  const collegeSuggestions = getCollegeSuggestions(partnerColleges, countries);

  // Resolve the typed/selected University name to its catalog id — covers both
  // picking an existing suggestion and a just-created college (handleCreateCollege
  // also sets this directly). Unresolved (legacy free-typed name not in the
  // catalog) stays null — Program then falls back to free text, no catalog filter.
  useEffect(() => {
    const trimmed = universityName.trim().toLowerCase();
    if (!trimmed) { setUniversityId(null); return; }
    const match = partnerColleges.find((c) => c.name.toLowerCase() === trimmed);
    setUniversityId(match?.id ?? null);
  }, [universityName, partnerColleges]);

  useEffect(() => {
    if (universityId) fetchPrograms(universityId);
    // fetchPrograms reads a module-level cache; omitting it (a new closure each
    // render) avoids refiring this effect every render — depending on universityId
    // alone is enough since a cache hit inside fetchPrograms makes repeats cheap.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [universityId]);

  // Empty until a university is chosen; catalog-filtered once the name resolves to
  // an id; falls back to the applications-history suggestions for a legacy
  // free-typed university that isn't in the catalog (never blocks entry).
  const catalogProgramSuggestions = universityId
    ? (programsByUniversity[universityId] ?? []).map((p) => p.name)
    : [];
  const effectiveProgramSuggestions = !universityName.trim()
    ? []
    : universityId
      ? catalogProgramSuggestions
      : programSuggestions;

  useEffect(() => {
    if (!open) {
      setLeadSearch("");
      setLeadOptions([]);
      setSelectedLead(null);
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
      setConsentBlocked(false);
    }
    if (open) setStageId(presetStageId ?? defaultStage?.id ?? "");
  }, [open, defaultStage?.id, presetStageId]);

  // Program suggestions are the one dataset here NOT shared with the other
  // Add Application screens — this reads real past-application university/
  // program pairs, while the lead-scoped sheet reads Settings' Fields of
  // Study instead. See use-application-reference-data.ts for the datasets
  // that ARE shared (agents, partner colleges, countries, intake months/years).
  useEffect(() => {
    if (!open) return;
    fetch("/api/v1/applications/suggestions")
      .then((r) => r.ok ? r.json() : null)
      .then((j) => { if (j?.data) setProgramSuggestions(j.data.programs ?? []); })
      .catch(() => {});
  }, [open]);

  // Check consent status when a lead is selected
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

  // Check the student's profile as soon as one is picked — BEFORE the form is filled — and show the
  // big pop-up if something is missing. If the check can't run the form stays usable: the create API
  // still enforces the rule when saving.
  const checkProfile = useCallback(async (leadId: string) => {
    try {
      const res = await fetch(`/api/v1/leads/${leadId}/profile-completeness`);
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

  // Debounced lead search
  useEffect(() => {
    if (!open || leadSearch.length < 2) { setLeadOptions([]); return; }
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
  }, [open, leadSearch]);

  if (!canManageApplications) return null;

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

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedLead) { toast.error("Select a student first"); return; }
    if (!universityName.trim() || !programName.trim()) { toast.error("University and program are required"); return; }

    setSubmitting(true);
    try {
      const body: Record<string, unknown> = {
        lead_id: selectedLead.id,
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

      const res = await fetch("/api/v1/applications", {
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

      toast.success("Application created");
      onOpenChange(false);
      onSuccess();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't create application. Try again.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="w-full sm:max-w-xl flex flex-col">
        <SheetHeader className="shrink-0 border-b pb-4">
          <SheetTitle>New Application</SheetTitle>
          <SheetDescription>
            Track a student&apos;s university application. The student will be promoted to Prospect automatically.
          </SheetDescription>
        </SheetHeader>

        <div className="flex-1 overflow-y-auto py-6 px-4 space-y-6">
          {/* Section: Student */}
          <div className="space-y-4">
            <h3 className="text-sm font-medium text-gray-900">Student</h3>
            <div className="space-y-1.5">
              <Label className="text-xs text-gray-600">
                Student <span className="text-destructive">*</span>
              </Label>
              {selectedLead ? (
                <div className="flex items-center gap-2 p-2 border rounded-md bg-muted/30">
                  <span className="flex-1 text-sm">
                    {[selectedLead.first_name, selectedLead.last_name].filter(Boolean).join(" ")}
                    {selectedLead.email && (
                      <span className="text-muted-foreground ml-1 text-xs">({selectedLead.email})</span>
                    )}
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
                  <MagnifyingGlassIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
                  <Input
                    value={leadSearch}
                    onChange={(e) => setLeadSearch(e.target.value)}
                    placeholder="Search by name or email..."
                    className="pl-8"
                  />
                  {leadSearch.length >= 2 && (
                    <div className="absolute z-10 w-full mt-1 bg-card border rounded-md shadow-lg max-h-48 overflow-y-auto">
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
                          className="w-full px-3 py-2 text-left text-sm hover:bg-muted transition-colors"
                        >
                          {[lead.first_name, lead.last_name].filter(Boolean).join(" ")}
                          {lead.email && (
                            <span className="text-muted-foreground ml-1 text-xs">({lead.email})</span>
                          )}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Section: Application Details */}
          <div className="space-y-4">
            <h3 className="text-sm font-medium text-gray-900">Application Details</h3>

            <DestinationsMultiSelect
              selected={countries}
              onChange={setCountries}
              options={countryOptions}
              label="Destination"
              optional={false}
            />

            <div className="space-y-1.5">
              <Label htmlFor="app-university" className="text-xs text-gray-600">
                University <span className="text-destructive">*</span>
              </Label>
              <AutocompleteInput
                id="app-university"
                value={universityName}
                onChange={setUniversityName}
                suggestions={collegeSuggestions}
                placeholder="e.g. Univ. of Melbourne"
                onCreateNew={handleCreateCollege}
                createLabel="university"
                skipConfirm
              />
            </div>

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label className="text-xs text-gray-600">Interested Degree Level</Label>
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
                <Label className="text-xs text-gray-600">Field of Study</Label>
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

            <div className="space-y-1.5">
              <Label htmlFor="app-program" className="text-xs text-gray-600">
                Program <span className="text-destructive">*</span>
              </Label>
              <AutocompleteInput
                id="app-program"
                value={programName}
                onChange={setProgramName}
                suggestions={effectiveProgramSuggestions}
                placeholder={!universityName.trim() ? "Select a university first" : "e.g. MSc Computer Science"}
                onCreateNew={handleCreateProgram}
                createLabel="program"
              />
            </div>

            <div className="space-y-1.5">
              <Label className="text-xs text-gray-600">Intake Term</Label>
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

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label className="text-xs text-gray-600">Stage</Label>
                <Select value={selectedStageId} onValueChange={setStageId} disabled={statusLoading}>
                  <SelectTrigger>
                    <SelectValue placeholder="Select stage" />
                  </SelectTrigger>
                  <SelectContent>
                    {statusStages.map((s) => (
                      <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="app-deadline" className="text-xs text-gray-600">Application Deadline</Label>
                <Input
                  id="app-deadline"
                  type="date"
                  value={deadline}
                  onChange={(e) => setDeadline(e.target.value)}
                />
              </div>
            </div>
          </div>

          {/* Section: Agent & Dates */}
          <div className="space-y-4">
            <h3 className="text-sm font-medium text-gray-900">Agent &amp; Dates</h3>

            <div className="space-y-1.5">
              <Label className="text-xs text-gray-600">Agent</Label>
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

            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label htmlFor="app-applied-date" className="text-xs text-gray-600">Applied Date</Label>
                <Input
                  id="app-applied-date"
                  type="date"
                  value={appliedDate}
                  onChange={(e) => setAppliedDate(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="app-intake-start" className="text-xs text-gray-600">Intake / Start Date</Label>
                <Input
                  id="app-intake-start"
                  type="date"
                  value={intakeStartDate}
                  onChange={(e) => setIntakeStartDate(e.target.value)}
                />
              </div>
            </div>
          </div>
        </div>

        <SheetFooter className="shrink-0 border-t pt-4 space-y-3">
          {profileMissing.length > 0 && selectedLead && (
            <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 w-full">
              This student&apos;s profile is incomplete. Missing: {profileMissing.join(", ")}.{" "}
              <button type="button" className="underline font-medium" onClick={() => void checkProfile(selectedLead.id)}>
                Check again
              </button>
            </p>
          )}
          {consentBlocked && selectedLead && (
            <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 w-full">
              This student must sign consent first.{" "}
              <a
                href={`/leads/${selectedLead.id}`}
                className="underline font-medium"
                target="_blank"
                rel="noopener noreferrer"
              >
                Manage consent
              </a>
            </p>
          )}
          <div className="flex w-full gap-4">
            <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting} className="flex-1">
              Cancel
            </Button>
            <Button
              onClick={handleSubmit}
              disabled={submitting || !selectedLead || !universityName.trim() || !programName.trim() || consentBlocked || profileMissing.length > 0}
              className="flex-1"
            >
              {submitting && <CircleNotchIcon className="h-4 w-4 mr-2 animate-spin" />}
              Create Application
            </Button>
          </div>
        </SheetFooter>
      </SheetContent>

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
    </Sheet>
  );
}
