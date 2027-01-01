// What the merged lead looks like (EDGEX-323). Pure, no database: merge.ts decides with it, the merge window suggests with it.
import { isOffFunnelLeadList } from "./list-funnel";
import type { Lead, LeadList } from "@/types/database";

export type FunnelList = Pick<LeadList, "id" | "slug" | "sort_order"> & { is_archive?: boolean | null; is_staging?: boolean | null };

/** Position in the funnel; -1 for archive, delete, staging or no list. */
export function funnelRank(listId: string | null | undefined, lists: FunnelList[]): number {
  const list = lists.find((l) => l.id === listId);
  return !list || list.is_staging || isOffFunnelLeadList(list) ? -1 : list.sort_order;
}

/** Is `other` further along than the lead being kept? A tie goes to the kept lead. */
export function isFurtherAlong(other: Pick<Lead, "list_id">, kept: Pick<Lead, "list_id">, lists: FunnelList[]): boolean {
  return funnelRank(other.list_id, lists) > funnelRank(kept.list_id, lists);
}

/** Which of two leads to suggest keeping: the one further along, on a tie the older. */
export function suggestKept<T extends Pick<Lead, "id" | "list_id" | "created_at">>(a: T, b: T, lists: FunnelList[]): string {
  if (isFurtherAlong(a, b, lists)) return a.id;
  if (isFurtherAlong(b, a, lists)) return b.id;
  return Date.parse(a.created_at) <= Date.parse(b.created_at) ? a.id : b.id;
}

// Copied together from the further lead, so stage, status and owner always match each other.
const FUNNEL_FIELDS = ["list_id", "pipeline_id", "stage_id", "status", "stage_changed_at", "lead_type", "on_hold"] as const;

/** The further lead's assignee and branch win, an empty one is filled from the other lead. The merge window promises the same. */
export function mergedOwners(kept: Pick<Lead, "assigned_to" | "branch_id">, other: Pick<Lead, "assigned_to" | "branch_id">, otherIsFurther: boolean) {
  const [winner, loser] = otherIsFurther ? [other, kept] : [kept, other];
  return { assigned_to: winner.assigned_to ?? loser.assigned_to, branch_id: winner.branch_id ?? loser.branch_id };
}

// The further lead's value wins; a value only one lead has is used.
const PROFILE_FIELDS = [
  "first_name", "last_name", "email", "phone", "city", "country", "preferred_contact_method", "entity_id",
  "company_name", "designation", "prospect_industry", "owner_id", "salutation", "company_email", "account_id",
  "destinations", "field_of_study", "degree_level", "nationality", "tags",
  "date_of_birth", "marital_status", "father_name", "mother_name", "full_address",
  "address_province", "address_district", "address_municipality", "address_ward", "address_tole",
  "emergency_contact_name", "emergency_contact_phone",
  "passport_number", "passport_issued_by", "passport_issued_date", "passport_expiry_date",
  "citizenship_number", "citizenship_issued_by", "citizenship_issued_date",
  "guardian_phone", "guardian_email", "guardian_relationship", "guardian_name",
  "see_gpa", "see_institution", "see_passed_year", "see_address", "see_awarding_body", "see_start_date", "see_end_date",
  "plus_two_gpa", "plus_two_institution", "plus_two_passed_year", "plus_two_address", "plus_two_awarding_body",
  "plus_two_start_date", "plus_two_end_date", "plus_two_stream_faculty",
  "bachelor_gpa", "bachelor_institution", "bachelor_passed_year", "bachelor_address", "bachelor_awarding_body",
  "bachelor_start_date", "bachelor_end_date", "bachelor_stream_faculty",
  "masters_gpa", "masters_institution", "masters_passed_year", "masters_address", "masters_awarding_body",
  "masters_start_date", "masters_end_date", "masters_stream_faculty",
  "sponsor_name", "sponsor_relationship", "source_of_funds", "scholarship_loan",
  "ielts_score", "pte_score", "toefl_score", "sat_score", "gre_gmat_score",
] as const;

// Where the lead first came from: only filled when the kept lead has nothing.
const SOURCE_FIELDS = ["intake_source", "intake_medium", "intake_campaign", "intake_account", "ref_code", "form_source", "form_config_id"] as const;

const isEmpty = (v: unknown) => v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);

const stable = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(stable)
  : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, stable(x)]))
  : v;

/** Equal as data: the database returns JSON keys in its own order. */
export const sameValue = (a: unknown, b: unknown) => JSON.stringify(stable(a ?? null)) === JSON.stringify(stable(b ?? null));

/** The columns that change on the kept lead. `tags` are never joined: tags[0] is the lead's one category. */
export function buildMergePatch(kept: Lead, other: Lead, otherIsFurther: boolean): Record<string, unknown> {
  const k = kept as unknown as Record<string, unknown>;
  const o = other as unknown as Record<string, unknown>;
  const winner = otherIsFurther ? o : k;
  const loser = otherIsFurther ? k : o;
  const next: Record<string, unknown> = mergedOwners(kept, other, otherIsFurther);

  if (otherIsFurther) for (const f of FUNNEL_FIELDS) next[f] = o[f];
  for (const f of PROFILE_FIELDS) next[f] = isEmpty(winner[f]) ? loser[f] : winner[f];
  for (const f of SOURCE_FIELDS) next[f] = isEmpty(k[f]) ? o[f] : k[f];
  for (const f of ["custom_fields", "file_urls"]) next[f] = { ...(loser[f] as object), ...(winner[f] as object) };

  // Fee: status, amount and notes move together. Paid always beats anything else.
  const paid = [winner, loser].find((l) => l.pre_app_fee_status === "paid");
  const fee = paid ?? (winner.pre_app_fee_status ? winner : loser);
  for (const f of ["pre_app_fee_status", "pre_app_fee_amount", "pre_app_fee_notes"]) next[f] = fee[f];

  // An empty value never replaces another empty one (null vs "" is not a change).
  return Object.fromEntries(
    Object.entries(next).filter(([f, v]) => v !== undefined && !(isEmpty(v) && isEmpty(k[f])) && !sameValue(v, k[f])),
  );
}

export interface Enrollment {
  fee_paid: boolean;
  fee_amount: number | null;
  notes: string | null;
  status: string;
}

/**
 * Both leads in the same class (EDGEX-327): the kept row takes over from the hidden one. Returns what changes on the kept
 * row, one {old, new} per group of columns that only make sense together, so undo puts a group back or leaves all of it.
 */
export function combineEnrollments(kept: Enrollment, hidden: Enrollment, hiddenIsFurther: boolean) {
  const [winner, loser] = hiddenIsFurther ? [hidden, kept] : [kept, hidden];
  const paid = kept.fee_paid === hidden.fee_paid ? null : kept.fee_paid ? kept : hidden;
  const fee = paid
    ? { fee_paid: true, fee_amount: paid.fee_amount }
    : { fee_paid: kept.fee_paid, fee_amount: winner.fee_amount ?? loser.fee_amount };
  const [mine, theirs] = [kept.notes?.trim(), hidden.notes?.trim()];
  const notes = !theirs || mine === theirs ? kept.notes : mine ? `${kept.notes}\n${hidden.notes}` : hidden.notes;
  const status = hidden.status === "active" ? "active" : kept.status;

  const groups: Partial<Enrollment>[] = [fee, { notes }, { status }];
  return groups.flatMap((next) => {
    const old = Object.fromEntries(Object.keys(next).map((k) => [k, kept[k as keyof Enrollment]]));
    return sameValue(old, next) ? [] : [{ old, new: next as Record<string, unknown> }];
  });
}
