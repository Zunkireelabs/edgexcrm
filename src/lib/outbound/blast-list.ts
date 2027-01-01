// The filters and numbers of the Email campaigns and SMS list pages (EDGEX-321), shared by both.
import type { ScopedClient } from "@/lib/supabase/scoped";
import { fetchAllRows } from "@/lib/supabase/paginate";

const STATUS_FILTERS = {
  draft: ["draft"],
  scheduled: ["scheduled"],
  sent: ["sent"],
  attention: ["failed", "partially_failed"],
} as const;

export interface BlastListFilters {
  statuses: readonly string[] | null;
  /** An ILIKE pattern, or null for no search. */
  namePattern: string | null;
}

export function parseBlastListFilters(params: URLSearchParams): { ok: true; filters: BlastListFilters } | { ok: false; errors: Record<string, string[]> } {
  const status = params.get("status");
  if (status && !Object.hasOwn(STATUS_FILTERS, status)) return { ok: false, errors: { status: ["Unknown status"] } };
  const q = (params.get("q") ?? "").trim();
  if (q.length > 100) return { ok: false, errors: { q: ["Must be at most 100 characters"] } };
  // PostgREST reads * as % and has no escape for it, so it becomes "any one character".
  const literal = q.replace(/[\\%_]/g, "\\$&").replace(/\*/g, "_");
  return {
    ok: true,
    filters: { statuses: status ? STATUS_FILTERS[status as keyof typeof STATUS_FILTERS] : null, namePattern: q ? `%${literal}%` : null },
  };
}

export interface BlastListSummary {
  counts: { all: number; draft: number; scheduled: number; sent: number; attention: number };
  last30: { sent: number; failed: number; campaigns: number };
  /** People sent to in each of the last six 7-day spans, oldest first, ending today in company time. */
  weeks: number[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKS = 6;

/** Throws when any read fails: the page shows no numbers rather than wrong ones. */
export async function loadBlastListSummary(db: ScopedClient, table: "email_blasts" | "sms_blasts", timeZone: string, now = new Date()): Promise<BlastListSummary> {
  const count = async (statuses: readonly string[] | null) => {
    let query = db.from(table).select("id", { count: "exact", head: true }).is("deleted_at", null);
    if (statuses) query = query.in("status", [...statuses]);
    const { count: n, error } = await query;
    if (error || n === null) throw new Error(error?.message ?? "no count returned");
    return n;
  };
  const since = new Date(now.getTime() - (WEEKS * 7 + 1) * DAY_MS).toISOString();
  const [all, draft, scheduled, sent, attention, finished] = await Promise.all([
    count(null),
    count(STATUS_FILTERS.draft),
    count(STATUS_FILTERS.scheduled),
    count(STATUS_FILTERS.sent),
    count(STATUS_FILTERS.attention),
    fetchAllRows<{ recipients_sent: number | null; recipients_failed: number | null; completed_at: string }>(
      (offset, limit) =>
        db
          .from(table)
          .select("recipients_sent, recipients_failed, completed_at")
          .is("deleted_at", null)
          .gte("completed_at", since)
          .order("id", { ascending: true })
          .range(offset, offset + limit - 1) as never,
    ),
  ]);

  const calendar = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const dayOf = (at: Date) => Date.parse(calendar.format(at)) / DAY_MS;
  const today = dayOf(now);
  const last30 = { sent: 0, failed: 0, campaigns: 0 };
  const weeks = Array<number>(WEEKS).fill(0);
  for (const row of finished) {
    const age = today - dayOf(new Date(row.completed_at));
    const people = row.recipients_sent ?? 0;
    if (age < 30) {
      last30.sent += people;
      last30.failed += row.recipients_failed ?? 0;
      if (people > 0) last30.campaigns += 1;
    }
    const week = Math.floor(age / 7);
    if (week >= 0 && week < WEEKS) weeks[WEEKS - 1 - week] += people;
  }
  return { counts: { all, draft, scheduled, sent, attention }, last30, weeks };
}
