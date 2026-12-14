/**
 * EDGEX-270: what an application needs BEFORE it can move forward into a stage. One pure, server-safe rule (no React) used by the
 * Stage card checklist, the "N missing" in Move to… and the server gate on every move (PATCH [id] and create-into-a-later-stage).
 *
 * Stages are recognised by slug first, then by name (like offer-tag.ts). A stage it doesn't recognise has NO checks, so other
 * tenants and pipelines are unaffected. Checks add up: a forward move to X needs every item of every recognised stage after the
 * current one, up to and including X. Moving back, or to an ended (lost) stage, is never checked. `applied_date` is not a check:
 * the server fills it in on reaching the submit stage (EDGEX-233). The course start date is not a check either: EDGEX-233 took it out
 * of the UI on purpose, and the intake is already asked for at Shortlisted, so Visa Approved / Enrolled have no checks of their own.
 */

export type RequirementField =
  | "intake_term" | "degree_level" | "field_of_study" | "application_fee_paid" | "offer_letter_url"
  | "tuition_fee" | "deposit_paid";

export interface RequirementItem {
  id: RequirementField;
  field: RequirementField;
  label: string;
}

const ITEM: Record<RequirementField, RequirementItem> = {
  intake_term: { id: "intake_term", field: "intake_term", label: "Intake" },
  degree_level: { id: "degree_level", field: "degree_level", label: "Degree level" },
  field_of_study: { id: "field_of_study", field: "field_of_study", label: "Field of study" },
  application_fee_paid: { id: "application_fee_paid", field: "application_fee_paid", label: "Application fee paid" },
  offer_letter_url: { id: "offer_letter_url", field: "offer_letter_url", label: "Offer letter uploaded" },
  tuition_fee: { id: "tuition_fee", field: "tuition_fee", label: "Tuition fee" },
  deposit_paid: { id: "deposit_paid", field: "deposit_paid", label: "Deposit paid" },
};

export const REQUIREMENT_FIELDS = Object.keys(ITEM) as RequirementField[];

/** Which items entering each recognised stage needs (keyed by the normalised slug). */
const BY_SLUG: Record<string, RequirementField[]> = {
  shortlisted: ["intake_term"],
  documents_pending: ["degree_level", "field_of_study"],
  applied: ["application_fee_paid"],
  conditional_offer: ["offer_letter_url"],
  unconditional_offer: ["offer_letter_url"],
  offer_accepted: ["tuition_fee"],
  visa_applied: ["deposit_paid"],
};

export interface RequirementStage {
  id?: string;
  slug?: string | null;
  name: string;
  position: number;
  terminal_type?: string | null;
  pipeline_id?: string | null;
}

/** The application values the checks read (an application row, or a row merged with the request's own changes). */
export type RequirementValues = Partial<Record<RequirementField, unknown>>;

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase().replace(/[-\s]+/g, "_");

/** Items needed to ENTER this stage (slug first, then name); none for a stage it doesn't recognise. */
export function requirementsOfStage(stage: Pick<RequirementStage, "slug" | "name"> | null | undefined): RequirementItem[] {
  if (!stage) return [];
  const fields = BY_SLUG[norm(stage.slug)] ?? BY_SLUG[norm(stage.name)] ?? [];
  return fields.map((f) => ITEM[f]);
}

/** True when the application has this item. */
export function hasRequirement(values: RequirementValues, item: Pick<RequirementItem, "field">): boolean {
  const v = values[item.field];
  switch (item.field) {
    case "application_fee_paid":
    case "deposit_paid":
      return v === true;
    case "tuition_fee":
      return v !== null && v !== undefined && v !== "";
    default:
      return typeof v === "string" ? v.trim() !== "" : v !== null && v !== undefined;
  }
}

/** Every item the move from→to needs (done or not), de-duplicated, in stage order. [] for back, ended or unknown moves. */
export function requiredForMove(stages: RequirementStage[], fromStageId: string, toStageId: string): RequirementItem[] {
  const from = stages.find((s) => s.id === fromStageId);
  const to = stages.find((s) => s.id === toStageId);
  if (!from || !to || from.id === to.id) return [];
  if (to.terminal_type === "lost") return [];
  if (to.position <= from.position) return [];
  const out = new Map<RequirementField, RequirementItem>();
  [...stages]
    .filter((s) => s.position > from.position && s.position <= to.position && s.terminal_type !== "lost")
    .sort((a, b) => a.position - b.position)
    .forEach((s) => requirementsOfStage(s).forEach((i) => out.set(i.field, i)));
  return [...out.values()];
}

/** What is still missing for the move from→to. */
export function missingForMove(values: RequirementValues, stages: RequirementStage[], fromStageId: string, toStageId: string): RequirementItem[] {
  return requiredForMove(stages, fromStageId, toStageId).filter((i) => !hasRequirement(values, i));
}

/** "Still needed before Applied: Application fee paid, Intake" */
export function missingMessage(stageName: string, missing: RequirementItem[]): string {
  return `Still needed before ${stageName}: ${missing.map((m) => m.label).join(", ")}`;
}
