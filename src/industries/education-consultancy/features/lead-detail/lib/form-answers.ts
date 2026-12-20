import { buildLeadAnswerRows, type LeadAnswerRow } from "@/lib/email/notify/events/new-lead-answers";
import type { LeadSubmissionSnapshot } from "@/lib/leads/submission-history";
import type { FormConfig } from "@/types/database";
import { formatDateTime } from "@/lib/date";

/** The student's form answers for the education lead page. Labels and values come from the same builder as the new-lead email. */

/** Custom keys the Details list already shows (only filtered where there is no form to say the student was asked). */
const IN_DETAILS = new Set(["city", "country", "destinations", "countries", "field_of_study", "degree_level", "study_level"]);

export interface AnswerGroup {
  id: string;
  title: string;
  /** When it was sent; absent for the lead's own custom_fields. */
  at?: string;
  rows: LeadAnswerRow[];
}

function withoutDetailKeys(custom: Record<string, unknown> | null | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(custom ?? {}).filter(([k]) => !IN_DETAILS.has(k)));
}

export function submissionRows(s: LeadSubmissionSnapshot): LeadAnswerRow[] {
  if (!s.form) return buildLeadAnswerRows(null, { custom_fields: withoutDetailKeys(s.custom_fields) }, { limit: null });
  // Empty columns must not hide what the body sent under the same name.
  const columns = Object.fromEntries(Object.entries({ city: s.city, country: s.country }).filter(([, v]) => v));
  return buildLeadAnswerRows(s.form as FormConfig, { ...s.raw_payload, ...columns, custom_fields: s.custom_fields }, { limit: null });
}

function formLabel(s: LeadSubmissionSnapshot): string {
  return s.form?.name?.trim() || "Answers";
}

function headingOf(s: LeadSubmissionSnapshot): string {
  return s.created_at ? `${formLabel(s)} · ${formatDateTime(s.created_at)}` : formLabel(s);
}

/** One group per submission with something to show, newest first. A lead with no submissions falls back to its own custom_fields. */
export function answerGroups(history: LeadSubmissionSnapshot[] | undefined, leadCustomFields: Record<string, unknown> | null | undefined): AnswerGroup[] {
  if (!history?.length) {
    const rows = submissionRows({ custom_fields: leadCustomFields ?? {} });
    return rows.length ? [{ id: "lead", title: "Answers", rows }] : [];
  }
  return history
    .map((s, i) => ({ id: s.id ?? String(i), title: formLabel(s), at: s.created_at, rows: submissionRows(s) }))
    .filter((g) => g.rows.length > 0)
    .reverse();
}

/** Everything one submission sent: who, then the answers, then where from. null when it sent nothing to show. */
export function submissionDetail(s: LeadSubmissionSnapshot): { rows: LeadAnswerRow[]; footer: string } | null {
  const who: [string, string | null | undefined][] = [
    ["Name", [s.first_name, s.last_name].filter(Boolean).join(" ")], ["Phone", s.phone], ["Email", s.email],
  ];
  const rows = [...who.flatMap(([label, value]) => (value ? [{ label, value }] : [])), ...submissionRows(s)];
  return rows.length ? { rows, footer: `Source: ${headingOf(s)}` } : null;
}

/** How far apart an event with no submission id may be from the submission it is matched to. */
const NEAR_MS = 5 * 60 * 1000;

export function matchSubmission(
  event: { at: string; submissionId?: string | null },
  history: LeadSubmissionSnapshot[] | undefined,
): LeadSubmissionSnapshot | null {
  if (event.submissionId) return history?.find((s) => s.id === event.submissionId) ?? null;
  const gap = (s: LeadSubmissionSnapshot) => Math.abs(new Date(s.created_at ?? 0).getTime() - new Date(event.at).getTime());
  const nearest = [...(history ?? [])].sort((a, b) => gap(a) - gap(b))[0];
  return nearest && gap(nearest) <= NEAR_MS ? nearest : null;
}
