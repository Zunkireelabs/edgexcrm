import type { SupabaseClient } from "@supabase/supabase-js";
import { EMPTY_TREE } from "@/lib/filters/types";
import { runApplicationsQuery, type ApplicationsBuilder, type ApplicationsScope } from "./applications-query";

// EDGEX-216: the Leads list "Applications" column. One call returns, for a page of leads, each lead's
// applications (university, course, intake, stage) so the cell can show a count + tags + a pop-up.
// Access is NOT decided here: the route resolves the caller's scope with resolveApplicationsScope (the same
// rule as the Applications page) and this runs through runApplicationsQuery, which already excludes deleted
// applications and applications of deleted leads.

/** The most lead ids one request may ask about (a Leads page is at most 100 rows). */
export const MAX_LEAD_IDS = 100;

export interface LeadApplicationSummary {
  id: string;
  university_name: string;
  program_name: string | null;
  intake_term: string | null;
  /** YYYY-MM-DD; shown as "Feb 2027" when there is no intake_term. */
  intake_start_date: string | null;
  /** applications.countries (text[]); shown in the pop-up after normalizeDestinations. */
  countries: string[];
  stage: { name: string; color: string | null; terminal_type: "won" | "lost" | null } | null;
}

/**
 * runApplicationsQuery filters on the embedded lead (leads.deleted_at, leads.assigned_to for branch scope),
 * so the select must keep the !inner lead embed, exactly like GET /api/v1/applications' ORDER_SELECT.
 */
export const SUMMARY_SELECT =
  "id, lead_id, university_name, program_name, intake_term, intake_start_date, countries, position, created_at, application_stages!applications_stage_id_fkey(name,color,terminal_type), leads!applications_lead_id_fkey!inner(id)";

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ParsedLeadIds = { ok: true; ids: string[] } | { ok: false; error: string };

/** "id,id,id" -> de-duplicated list. Every id must be a UUID, at most MAX_LEAD_IDS of them. Nothing asked about -> an empty list. */
export function parseLeadIds(raw: string | null): ParsedLeadIds {
  const parts = (raw ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (parts.length === 0) return { ok: true, ids: [] };
  const bad = parts.find((p) => !UUID_SHAPE.test(p));
  if (bad) return { ok: false, error: "lead_ids must be a comma-separated list of UUIDs" };
  const ids = Array.from(new Set(parts.map((p) => p.toLowerCase())));
  if (ids.length > MAX_LEAD_IDS) return { ok: false, error: `lead_ids accepts at most ${MAX_LEAD_IDS} ids` };
  return { ok: true, ids };
}

type Row = {
  id: string;
  lead_id: string;
  university_name: string;
  program_name: string | null;
  intake_term: string | null;
  intake_start_date: string | null;
  countries?: string[] | null;
  position: number | null;
  created_at: string;
  application_stages?: LeadApplicationSummary["stage"] | NonNullable<LeadApplicationSummary["stage"]>[] | null;
};

/**
 * Pure: rows from the query -> { leadId: summaries }. Same order as the student page's Applications list:
 * `position` ascending (the drag-reorder order, rows without one last), then oldest first, then id.
 * A lead with no applications is simply absent.
 */
export function groupSummaries(rows: Row[]): Record<string, LeadApplicationSummary[]> {
  const cmp = <T extends string | number>(a: T, b: T) => (a < b ? -1 : a > b ? 1 : 0);
  const sorted = [...rows].sort((a, b) => {
    const pa = a.position ?? Number.POSITIVE_INFINITY;
    const pb = b.position ?? Number.POSITIVE_INFINITY;
    return (pa === pb ? 0 : pa < pb ? -1 : 1) || cmp(a.created_at, b.created_at) || cmp(a.id, b.id);
  });
  const out: Record<string, LeadApplicationSummary[]> = {};
  for (const r of sorted) {
    const st = Array.isArray(r.application_stages) ? (r.application_stages[0] ?? null) : (r.application_stages ?? null);
    (out[r.lead_id] ??= []).push({
      id: r.id,
      university_name: r.university_name,
      program_name: r.program_name ?? null,
      intake_term: r.intake_term ?? null,
      intake_start_date: r.intake_start_date ?? null,
      countries: Array.isArray(r.countries) ? r.countries : [],
      stage: st ? { name: st.name, color: st.color ?? null, terminal_type: st.terminal_type ?? null } : null,
    });
  }
  return out;
}

export interface LoadSummariesInput {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: SupabaseClient<any>;
  tenantId: string;
  industryId: string | null;
  /** From resolveApplicationsScope: the caller's own / branch / all rule. */
  scope: ApplicationsScope;
  leadIds: string[];
}

export type LoadSummariesResult = { ok: true; data: Record<string, LeadApplicationSummary[]> } | { ok: false; error: string };

export async function loadLeadApplicationSummaries(input: LoadSummariesInput): Promise<LoadSummariesResult> {
  const { supabase, tenantId, industryId, leadIds } = input;
  const wanted = new Set(leadIds);
  // Narrowing only: an own-scope caller's visible-lead list can be thousands long; keep just the ones asked about.
  // (The refine below applies the same restriction, so this can never widen what the caller sees.)
  const scope: ApplicationsScope = {
    leadIds: input.scope.leadIds === null ? null : input.scope.leadIds.filter((id) => wanted.has(id)),
    teamMemberIds: input.scope.teamMemberIds,
  };
  const res = await runApplicationsQuery({
    supabase,
    tenantId,
    scope,
    tree: EMPTY_TREE,
    refine: (b: ApplicationsBuilder) => b.in("lead_id", leadIds),
    ctx: { tz: "UTC", now: new Date(), industryId, permissions: {} },
    mode: "rows",
    select: SUMMARY_SELECT,
    sort: "newest",
  });
  if (!res.ok || res.mode !== "rows") return { ok: false, error: res.ok ? "unexpected result mode" : res.error };
  if (res.truncated) return { ok: false, error: "application read hit the row ceiling" };
  return { ok: true, data: groupSummaries(res.rows as unknown as Row[]) };
}
