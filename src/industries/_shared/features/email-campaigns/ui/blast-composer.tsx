"use client";

// Draft-blast composer (OUTREACH-PHASE1-BRIEF.md §7.4). Reuses the existing
// advanced-filter builder for the audience — no second filter UI — mirrors
// src/industries/_shared/features/sms/ui/blast-composer.tsx's shape almost
// exactly; the differences are email-specific fields (subject, HTML body,
// from-name override) and no character/credit counter (email has none).
//
// Education companies pick a ready-made design and edit the words in the email itself (EDGEX-312); Own HTML is below.
//
// The HTML body reuses HtmlSourceEditor (built for confirmation emails +
// email rules, #435) with the format toggle hidden — body_template is
// always HTML here, no rich-text/plain-text ambiguity to disambiguate. The
// live sample preview (rendered by /preview) is still what shows the actual
// recipient result; the editor's own preview tab is structural-only.

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { HtmlSourceEditor } from "@/industries/_shared/features/email/components/html-source-editor";
import { Button } from "@/components/ui/button";
import { AdvancedFilterBar } from "@/components/filters/advanced-filter-bar";
import type { FilterOption, HierarchicalFieldGroups } from "@/components/filters/types";
import { leadFields, forAudienceBuilder } from "@/lib/filters/registry/leads";
import { isOffFunnelLeadList } from "@/lib/leads/list-funnel";
import { useEduTaxonomy } from "@/hooks/use-edu-taxonomy";
import { EMPTY_TREE, type CompileCtx, type FilterCondition, type FilterTree } from "@/lib/filters/types";
import { conditionSchema } from "@/lib/filters/schema";
import { HEARD_FROM_OPTIONS } from "@/lib/filters/heard-from";
import { PROSPECT_INDUSTRIES } from "@/industries/it-agency/leads/prospect-industries";
import { RecipientsPreviewDialog } from "./recipients-preview-dialog";
import { SendConfirmDialog } from "./send-confirm-dialog";
import { emailBlastSend, emailBlastGet, EmailBlastApiError } from "../lib/api-client";
import type { EmailBlastAudienceCountResponse, EmailBlastRow, EmailBlastPreviewResponse, EmailBlastSettings } from "../lib/types";
import { formatTime } from "@/lib/date";
import { DesignPicker } from "./design-picker";
import { TemplateComposeBody } from "@/industries/education-consultancy/features/email-templates/components/template-compose-body";
import { useTemplateValues } from "@/industries/education-consultancy/features/email-templates/hooks/use-template-values";
import type { TemplateBrand } from "@/industries/education-consultancy/features/email-templates/lib/render";
import { initialTemplateState, type TemplateState } from "@/industries/education-consultancy/features/email-templates/lib/state";
import type { DesignId } from "@/industries/education-consultancy/features/email-templates/lib/templates";

// Same fallback options as the SMS composer — no per-pipeline list on this
// surface, and the same status/tag vocabulary leads-table.tsx offers.
const STATUS_OPTIONS: FilterOption[] = [
  { value: "all", label: "All Status" },
  { value: "new", label: "New" },
  { value: "partial", label: "Partial" },
  { value: "contacted", label: "Contacted" },
  { value: "enrolled", label: "Enrolled" },
  { value: "rejected", label: "Rejected" },
];
const TAG_OPTIONS: FilterOption[] = [{ value: "student", label: "Student" }];

/** Renders the persistent audience-count line's "incl. X, Y, Z" clause.
 *  Mirrors src/industries/_shared/features/sms/ui/blast-composer.tsx's
 *  formatAudienceCountLine — small enough (and channel-agnostic enough) that
 *  duplicating it here beats importing across feature-UI boundaries. */
export function formatAudienceCountLine(audienceCount: { matched: number; sendable: number; sampleNames: string[] }): string {
  const { matched, sendable, sampleNames } = audienceCount;
  if (sampleNames.length === 0) {
    return `${sendable} sendable of ${matched} matched leads.`;
  }
  const remainder = matched - sampleNames.length;
  return `${sendable} sendable of ${matched} matched — incl. ${sampleNames.join(", ")}${remainder > 0 ? `, +${remainder} more` : ""}.`;
}

/** Folds an in-progress draft condition into a committed tree by `id`. */
export function withDraft(tree: FilterTree, draft: FilterCondition | null): FilterTree {
  if (!draft) return tree;
  const exists = tree.conditions.some((c) => c.id === draft.id);
  return {
    ...tree,
    conditions: exists ? tree.conditions.map((c) => (c.id === draft.id ? draft : c)) : [...tree.conditions, draft],
  };
}

export type ComposerLeadList = { id: string; name: string; slug: string; is_staging?: boolean; is_archive: boolean };

/** Which of the 4 picker categories a lead list belongs to — drives the
 *  chip's prefix label (FilterOption.groupLabel, resolved by
 *  resolvePrefixLabel in chip-label.ts) so a Leads Organize pick reads
 *  "Leads Organize: X", not the shared field's generic "Stage: X". Order
 *  matters: Archive/Delete are also off-funnel, so they're checked before
 *  the generic isOffFunnelLeadList fallback. */
function stageGroupLabel(list: ComposerLeadList): string {
  if (list.is_staging) return "Leads Organize";
  if (list.is_archive) return "Archive";
  if (list.slug === "delete") return "Delete";
  return "Stage";
}

export function buildAudienceOptionOverrides(input: {
  forms: { id: string; name: string }[];
  sourceFacet: { name: string; count: number }[];
  assigneeFacet: { name: string; count: number }[];
  roster: { user_id: string; name: string }[];
  leadLists: ComposerLeadList[];
  fieldsOfStudy: string[];
  studyLevels: string[];
}): Partial<Record<string, FilterOption[]>> {
  const collaborators = input.roster.map((m) => ({ value: m.user_id, label: m.name }));
  const memberNameById = new Map(collaborators.map((o) => [o.value, o.label]));
  return {
    form: input.forms.map((f) => ({ value: f.id, label: f.name })),
    // field_of_study/degree_level: this composer's registry() below always
    // passes industryId: "education_consultancy" (this feature is education-
    // only per meta.ts), so both fields are always offered — same Settings-
    // catalog source as leads-table.tsx, fetched via useEduTaxonomy() below.
    field_of_study: input.fieldsOfStudy.map((name) => ({ value: name, label: name })),
    degree_level: input.studyLevels.map((name) => ({ value: name, label: name })),
    // heard_from: fixed list (src/lib/filters/heard-from.ts); without it the select shows an empty dropdown (same F-11 class).
    heard_from: HEARD_FROM_OPTIONS.map((o) => ({ value: o.value, label: o.label })),
    source: input.sourceFacet.map((o) => ({ value: o.name, label: o.name })),
    assignees: input.assigneeFacet
      .filter((o) => o.name !== "unassigned")
      .map((o) => ({ value: o.name, label: memberNameById.get(o.name) ?? o.name })),
    collaborators,
    status: STATUS_OPTIONS,
    industry: PROSPECT_INDUSTRIES.map((ind) => ({ value: ind.value, label: ind.label })),
    tags: TAG_OPTIONS,
    // Every lead list, unfiltered — this is the label/lookup source for the
    // "stage" field's committed chips (Stage, Leads Organize, Archive, and
    // Delete all commit as { field: "stage", value: <list_id> }; see
    // buildStageHierarchy below). Narrowing this to only the 4 pipeline-stage
    // lists (as it used to be) meant any Leads Organize / Archive / Delete
    // pick had no matching option: formatChipLabel fell back to printing the
    // raw list_id UUID on the chip, and reopening that chip rendered
    // FilterConditionEditor with none of its radio options selected (looked
    // like the pick had reverted to a blank "Stage" panel). What's initially
    // OFFERED when adding a new filter is still governed separately by
    // buildStageHierarchy's own (narrower, isAdmin-aware) filtering — this
    // array only has to be able to NAME and RE-SELECT whatever was already
    // picked, so it must be the full set. groupLabel tags each option with
    // which of the 4 picker categories it came from, purely for chip/panel
    // display (resolvePrefixLabel) — the committed condition is still always
    // { field: "stage", value: l.id } underneath, unaffected by this tag.
    stage: input.leadLists.map((l) => ({ value: l.id, label: l.name, groupLabel: stageGroupLabel(l) })),
  };
}

/** "Leads Organize" (is_staging=true) vs "Stage" (is_staging=false, each
 *  expandable to STATUS_OPTIONS) groups for the "Add filter" picker's stage
 *  field — mirrors the leads-page sidebar grouping. Email-blast composer
 *  only; SMS composer and leads-table keep the flat picker unaffected. */
export function buildStageHierarchy(leadLists: ComposerLeadList[], isAdmin: boolean): HierarchicalFieldGroups {
  const statusLeaves = STATUS_OPTIONS.filter((o) => o.value !== "all").map((o) => ({ value: o.value, label: o.label }));
  const archiveList = leadLists.find((l) => !l.is_staging && l.is_archive === true);
  const deleteList = leadLists.find((l) => !l.is_staging && l.slug === "delete");
  return {
    orgLists: isAdmin ? leadLists.filter((l) => l.is_staging && !l.is_archive).map((l) => ({ value: l.id, label: l.name })) : [],
    stages: leadLists
      .filter((l) => !l.is_staging && !isOffFunnelLeadList(l))
      .map((l) => ({ value: l.id, label: l.name, statusOptions: statusLeaves })),
    archive: archiveList ? { value: archiveList.id, label: archiveList.name } : null,
    deleteList: deleteList ? { value: deleteList.id, label: deleteList.name } : null,
  };
}

/** The audience filter's fields and the company's own option lists; shared by the composer and the scheduled view. */
export function useAudienceFields() {
  const registry = useMemo(
    () => leadFields({ tz: "UTC", now: new Date(0), industryId: "education_consultancy", permissions: {} } satisfies CompileCtx),
    []
  );
  const fields = useMemo(() => forAudienceBuilder(Object.values(registry)), [registry]);

  const [forms, setForms] = useState<{ id: string; name: string }[]>([]);
  const [sourceFacet, setSourceFacet] = useState<{ name: string; count: number }[]>([]);
  const [assigneeFacet, setAssigneeFacet] = useState<{ name: string; count: number }[]>([]);
  const [roster, setRoster] = useState<{ user_id: string; name: string }[]>([]);
  const [leadLists, setLeadLists] = useState<{ id: string; name: string; slug: string; is_staging?: boolean; is_archive: boolean }[]>([]);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      emailBlastGet<{ id: string; name: string }[]>("/api/v1/form-configs")
        .then(({ data }) => {
          if (!cancelled) setForms(data);
        })
        .catch(() => void 0),
      emailBlastGet<{ id: string; name: string; slug: string; is_staging?: boolean; is_archive: boolean }[]>("/api/v1/lead-lists")
        .then(({ data }) => {
          if (!cancelled) setLeadLists(data);
        })
        .catch(() => void 0),
      emailBlastGet<{
        facets?: { source?: { options: { name: string; count: number }[] } | null; assignee?: { options: { name: string; count: number }[] } | null };
      }>("/api/v1/leads?facets=source,assignee")
        .then(({ data }) => {
          if (cancelled) return;
          setSourceFacet(data.facets?.source?.options ?? []);
          setAssigneeFacet(data.facets?.assignee?.options ?? []);
        })
        .catch(() => void 0),
      emailBlastGet<{ user_id: string; name: string }[]>("/api/v1/team?minimal=1")
        .then(({ data }) => {
          if (!cancelled) setRoster(data);
        })
        .catch(() => void 0),
    ]).then(() => {
      if (!cancelled) setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const { fieldsOfStudy: eduFieldsOfStudy, studyLevels: eduStudyLevels } = useEduTaxonomy();
  const overrides = useMemo(
    () => buildAudienceOptionOverrides({ forms, sourceFacet, assigneeFacet, roster, leadLists, fieldsOfStudy: eduFieldsOfStudy, studyLevels: eduStudyLevels }),
    [forms, sourceFacet, assigneeFacet, roster, leadLists, eduFieldsOfStudy, eduStudyLevels]
  );
  return { registry, fields, leadLists, overrides, ready };
}

/** The editor's state for a saved design, or the starter words (with a button label, so a Button link can be added). */
export function wordsFrom(design: EmailBlastRow["design"]): TemplateState {
  const start = initialTemplateState();
  if (!design) return { ...start, ctaLabel: "Book a session" };
  return {
    ...start, design: design.design as DesignId, eyebrow: design.eyebrow, heading: design.heading, bodyHtml: design.body_html,
    ctaLabel: design.cta_label, ctaUrl: design.cta_url, signoff: design.signoff,
  };
}

function designOf(s: TemplateState) {
  return { design: s.design, eyebrow: s.eyebrow, heading: s.heading, body_html: s.bodyHtml, cta_label: s.ctaLabel, cta_url: s.ctaUrl, signoff: s.signoff };
}

interface BlastComposerProps {
  /** Education companies only: the ready-made designs. */
  designs: boolean;
  timeZone: string;
  blast: EmailBlastRow;
  onSent: () => void;
  canSendEmail: boolean;
  isAdmin: boolean;
}

const AUTOSAVE_DEBOUNCE_MS = 800;
const PREVIEW_DEBOUNCE_MS = 600;

export function BlastComposer({ blast, onSent, canSendEmail, isAdmin, designs, timeZone }: BlastComposerProps) {
  const router = useRouter();

  const [name, setName] = useState(blast.name);
  const [subject, setSubject] = useState(blast.subject_template);
  const [body, setBody] = useState(blast.body_template.trim() ? blast.body_template : "");
  // A new campaign starts with a design; a draft that already has HTML opens as Own HTML, unchanged.
  const [useDesign, setUseDesign] = useState(designs && (!!blast.design || !blast.body_template.trim()));
  const [words, setWords] = useState(() => wordsFrom(blast.design));
  const templateData = useTemplateValues(undefined, designs);
  const brand = useMemo<TemplateBrand | null>(() => {
    const b = templateData?.brand;
    if (!b) return null;
    return {
      name: b.name, logoUrl: b.logoUrl, color: b.color, accent: b.accent, helpEmail: b.helpEmail, mailingAddress: templateData?.mailing_address ?? null,
      links: b.links ?? null, iconBase: b.iconBase ?? null, assetBase: typeof window !== "undefined" ? window.location.origin : null,
    };
  }, [templateData]);
  const chipValues = useMemo(() => ({ first_name: "there", company: brand?.name }), [brand?.name]);
  const editorRef = useRef<HTMLDivElement>(null);
  const [fromNameOverride, setFromNameOverride] = useState(blast.from_name_override ?? "");
  const [tree, setTree] = useState<FilterTree>(blast.audience_filter ?? EMPTY_TREE);
  const [draftCondition, setDraftCondition] = useState<FilterCondition | null>(null);
  const [saving, setSaving] = useState(false);
  const [savedAt, setSavedAt] = useState<Date | null>(null);

  const [audienceCount, setAudienceCount] = useState<{ matched: number; sendable: number; sampleNames: string[] } | null>(null);
  const [audienceCountLoading, setAudienceCountLoading] = useState(false);
  const [recipientsPreviewOpen, setRecipientsPreviewOpen] = useState(false);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [preview, setPreview] = useState<EmailBlastPreviewResponse | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  const { fields, leadLists, overrides: audienceOptionOverrides } = useAudienceFields();
  // Tenant's per-blast recipient cap (F4, docs/BLAST-F3-F4-FIX-BRIEF.md) —
  // mirrors the SMS composer's smsSettings fetch exactly, so the audience
  // count line can warn BEFORE Review & send, not leave the server's 422
  // MAX_RECIPIENTS_EXCEEDED as the only signal.
  const [emailSettings, setEmailSettings] = useState<EmailBlastSettings | null>(null);

  useEffect(() => {
    let cancelled = false;

    emailBlastGet<EmailBlastSettings>("/api/v1/email-blasts/settings")
      .then(({ data }) => {
        if (!cancelled) setEmailSettings(data);
      })
      .catch(() => void 0);

    return () => {
      cancelled = true;
    };
  }, []);

  const hierarchicalGroups = useMemo(() => ({ stage: buildStageHierarchy(leadLists, isAdmin) }), [leadLists, isAdmin]);

  const autosaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const audienceCountTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Autosave — same posture as the SMS composer: the parent only mounts this
  // component while blast.status === "draft".
  const payload = {
    name,
    subject_template: subject,
    // The API needs a body; a designed campaign keeps whatever own HTML there was.
    body_template: body || " ",
    from_name_override: fromNameOverride.trim() || null,
    audience_filter: tree,
    ...(designs ? { design: useDesign ? designOf(words) : null } : {}),
  };
  const payloadKey = JSON.stringify(payload);
  // What was on screen when the draft opened: opening it must not save anything.
  const savedKey = useRef(payloadKey);
  const saveChain = useRef<Promise<unknown>>(Promise.resolve());
  /** Saves in order, so an older save can never land after a newer one. */
  function save(): Promise<unknown> {
    const key = payloadKey;
    const run = saveChain.current.then(async () => {
      setSaving(true);
      try {
        await emailBlastSend<EmailBlastRow>(`/api/v1/email-blasts/${blast.id}`, "PATCH", JSON.parse(key));
        savedKey.current = key;
        setSavedAt(new Date());
      } finally {
        setSaving(false);
      }
    });
    saveChain.current = run.catch(() => void 0);
    return run;
  }

  useEffect(() => {
    if (payloadKey === savedKey.current) return;
    autosaveTimer.current = setTimeout(() => {
      save().catch((e: EmailBlastApiError) => toast.error(`Autosave failed: ${e.message}`));
    }, AUTOSAVE_DEBOUNCE_MS);
    return () => {
      if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [payloadKey]);

  function insertFirstName() {
    const selection = window.getSelection();
    const node = selection?.anchorNode;
    const element = node instanceof Element ? node : node?.parentElement;
    if (!element?.closest("[data-edit]") || !editorRef.current?.contains(element)) {
      toast.info("Click in the email where the name should go, then press Insert first name.");
      return;
    }
    // Typed through the browser so the editor reads it like any other edit, and undo works.
    document.execCommand("insertText", false, "{{first_name}}");
  }

  // Audience match count — decoupled from subject/body, same F-12/F-13
  // posture as the SMS composer: fires on mount and whenever the filter tree
  // (including an in-progress draft condition, once valid) changes.
  const isDraftValid = draftCondition ? conditionSchema.safeParse(draftCondition).success : false;
  useEffect(() => {
    setAudienceCountLoading(true);
    if (audienceCountTimer.current) clearTimeout(audienceCountTimer.current);
    audienceCountTimer.current = setTimeout(() => {
      const previewTree = withDraft(tree, isDraftValid ? draftCondition : null);
      emailBlastSend<EmailBlastAudienceCountResponse>(`/api/v1/email-blasts/${blast.id}/audience-count`, "POST", { audience_filter: previewTree })
        .then((r) => setAudienceCount({ matched: r.matched, sendable: r.sendable, sampleNames: r.sampleNames }))
        .catch(() => void 0)
        .finally(() => setAudienceCountLoading(false));
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      if (audienceCountTimer.current) clearTimeout(audienceCountTimer.current);
    };
  }, [tree, blast.id, draftCondition, isDraftValid]);

  async function openReviewAndSend() {
    setPreviewLoading(true);
    try {
      // Send and Schedule use the saved campaign, so the last save has to land first.
      if (autosaveTimer.current) clearTimeout(autosaveTimer.current);
      await save();
      const p = await emailBlastSend<EmailBlastPreviewResponse>(`/api/v1/email-blasts/${blast.id}/preview`, "POST", {
        subject_template: subject,
        body_template: body,
        audience_filter: tree,
        ...(designs ? { design: useDesign ? designOf(words) : null } : {}),
      });
      setPreview(p);
      setSendError(null);
      setConfirmOpen(true);
    } catch (e) {
      toast.error(e instanceof EmailBlastApiError ? e.message : "Couldn't build preview. Try again.");
    } finally {
      setPreviewLoading(false);
    }
  }

  /** `sendAtLocal` = schedule for that company time; without it, send now. */
  async function handleConfirmSend(sendAtLocal?: string) {
    setSending(true);
    setSendError(null);
    try {
      if (sendAtLocal) {
        await emailBlastSend(`/api/v1/email-blasts/${blast.id}/schedule`, "POST", { send_at_local: sendAtLocal });
        toast.success("Campaign scheduled.");
      } else {
        await emailBlastSend(`/api/v1/email-blasts/${blast.id}/send`, "POST");
        toast.success("Campaign queued for send.");
      }
      setConfirmOpen(false);
      onSent();
      router.refresh();
    } catch (e) {
      setSendError(e instanceof EmailBlastApiError ? e.message : "Failed to send campaign.");
    } finally {
      setSending(false);
    }
  }

  // Null max_recipients_per_blast (settings not loaded yet) never blocks
  // sending — early-warning UX layer on top of the server's real enforcement
  // (send/route.ts's MAX_RECIPIENTS_EXCEEDED), not a replacement for it, so a
  // slow/failed settings fetch fails open here and is still caught server-side.
  const recipientCap = emailSettings?.max_recipients_per_blast ?? null;
  const overCapBy = recipientCap !== null && audienceCount ? audienceCount.sendable - recipientCap : 0;
  const isOverCap = overCapBy > 0;

  return (
    <div className="@container/composer">
      {/* Two sides when the page area is wide enough. The DOM order stays the one-column order and every part is rendered once,
          so a change of width never remounts the editor. The last row takes the email's extra height. */}
      <div className="flex flex-col gap-6 @min-[900px]/composer:grid @min-[900px]/composer:grid-cols-[372px_minmax(0,1fr)] @min-[900px]/composer:grid-rows-[repeat(6,auto)_1fr] @min-[900px]/composer:items-start @min-[900px]/composer:gap-x-8">
      <div className="flex min-w-0 flex-col gap-1.5 @min-[900px]/composer:col-start-1">
        <Label htmlFor="blast-name">Campaign name</Label>
        <Input id="blast-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. August intake reminder" disabled={!canSendEmail} />
      </div>

      <div className="flex min-w-0 flex-col gap-1.5 @min-[900px]/composer:col-start-1">
        <Label htmlFor="blast-from-name">From name (optional)</Label>
        <Input
          id="blast-from-name"
          value={fromNameOverride}
          onChange={(e) => setFromNameOverride(e.target.value)}
          placeholder="Leave blank to use your company name"
          disabled={!canSendEmail}
        />
      </div>

      <div className="flex min-w-0 flex-col gap-1.5 @min-[900px]/composer:col-start-1">
        <Label htmlFor="blast-subject">Subject</Label>
        <Input id="blast-subject" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Hi {{first_name}}, …" disabled={!canSendEmail} />
      </div>

      {designs && (
        <div className="flex min-w-0 flex-col gap-1.5 @min-[900px]/composer:col-start-1">
          <Label>Design</Label>
          <DesignPicker
            value={useDesign ? words.design : "html"}
            words={words}
            brand={brand}
            disabled={!canSendEmail}
            onPick={(design) => {
              setUseDesign(design !== "html");
              // The words stay; only the look changes.
              if (design !== "html") setWords((w) => ({ ...w, design, rev: w.rev + 1 }));
            }}
          />
        </div>
      )}

      <div className="flex min-w-0 flex-col gap-1.5 @min-[900px]/composer:col-start-2 @min-[900px]/composer:row-start-1 @min-[900px]/composer:row-span-7">
        <Label htmlFor={useDesign ? undefined : "blast-body"}>Email</Label>
        {useDesign ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              {/* mousedown is cancelled so the cursor stays in the email */}
              <Button type="button" variant="outline" size="sm" disabled={!canSendEmail} onMouseDown={(e) => e.preventDefault()} onClick={insertFirstName}>
                Insert first name
              </Button>
              <span className="text-xs text-muted-foreground">
                Click any words in the email to change them. If a lead has no first name, the email says “Hi there”.
              </span>
            </div>
            {brand ? (
              <div ref={editorRef} className="flex h-[560px] flex-col @min-[900px]/composer:h-[max(460px,calc(100dvh-280px))]">
                <TemplateComposeBody state={words} setState={setWords} brand={brand} facts={{}} values={chipValues} senderName={null} />
              </div>
            ) : (
              <p className="py-6 text-center text-sm text-muted-foreground">Loading email…</p>
            )}
          </>
        ) : (
          <div className="@min-[900px]/composer:[&_textarea]:h-[max(460px,calc(100dvh-280px))]">
          <HtmlSourceEditor
            value={body}
            onChange={setBody}
            placeholder="<p>Hi {{first_name}}, …</p>"
            format="html"
            onFormatChange={() => void 0}
            showFormatToggle={false}
            disabled={!canSendEmail}
          />
          </div>
        )}
        <p className="text-xs text-muted-foreground">{saving ? "Saving…" : savedAt ? `Saved ${formatTime(savedAt, timeZone)}` : "Draft"}</p>
      </div>

      <div className="flex min-w-0 flex-col gap-1.5 @min-[900px]/composer:col-start-1">
        <Label>Audience</Label>
        {/* Long filter chips wrap inside the narrow side instead of running over the email. */}
        <div className="min-w-0 [&_[data-testid=filter-chip]]:min-w-0 [&_[data-testid=filter-chip]]:text-left [&_[data-testid=filter-chip]]:[overflow-wrap:anywhere] [&_div:has(>[data-testid=filter-chip])]:h-auto [&_div:has(>[data-testid=filter-chip])]:min-h-7 [&_div:has(>[data-testid=filter-chip])]:max-w-full [&_div:has(>[data-testid=filter-chip])]:shrink">
        <AdvancedFilterBar
          entity="leads"
          fields={fields}
          value={tree}
          onChange={setTree}
          allowGroups={false}
          optionOverrides={audienceOptionOverrides}
          onDraftConditionChange={setDraftCondition}
          hierarchicalGroups={hierarchicalGroups}
        />
        </div>
        {audienceCountLoading ? (
          <p className="text-xs text-muted-foreground">Counting matches…</p>
        ) : audienceCount && audienceCount.matched === 0 ? (
          <p className="text-xs font-medium text-amber-600 dark:text-amber-500">No leads match this filter.</p>
        ) : audienceCount ? (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="min-w-0 break-words text-xs text-muted-foreground">{formatAudienceCountLine(audienceCount)}</p>
            {audienceCount.sendable > 0 && (
              <button
                type="button"
                onClick={() => setRecipientsPreviewOpen(true)}
                className="text-xs font-medium text-primary underline-offset-2 hover:underline"
              >
                Preview recipients
              </button>
            )}
            {isOverCap && (
              <p className="text-xs font-medium text-destructive">
                Exceeds this tenant&apos;s {recipientCap}-recipient cap by {overCapBy} — narrow your filter to send, or ask an
                owner/admin to raise the cap in Settings → Communications.
              </p>
            )}
          </div>
        ) : null}
      </div>

      {canSendEmail && (
        <div className="flex items-center gap-2 @min-[900px]/composer:col-start-1">
          <Button onClick={openReviewAndSend} disabled={!subject.trim() || (!useDesign && !body.trim()) || previewLoading || isOverCap}>
            {previewLoading ? "Preparing…" : "Review & send"}
          </Button>
        </div>
      )}
      </div>

      <RecipientsPreviewDialog open={recipientsPreviewOpen} onOpenChange={setRecipientsPreviewOpen} blastId={blast.id} audienceFilter={tree} />

      <SendConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        preview={preview}
        sending={sending}
        error={sendError}
        timeZone={timeZone}
        onConfirm={handleConfirmSend}
      />
    </div>
  );
}
