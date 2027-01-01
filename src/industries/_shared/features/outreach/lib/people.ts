import type { AuthContext } from "@/lib/api/auth";
import { shouldRestrictToSelf } from "@/lib/api/permissions";
import { pgLike } from "@/lib/filters/pgrst";
import type { ScopedClient } from "@/lib/supabase/scoped";
import type { OutreachChannel } from "./channel";

// Who is in a message plan (Outreach -> People): one definition for the list and its filter counts.

export const PEOPLE_VIEWS = ["all", "active", "replied", "paused", "finished"] as const;
export type PeopleView = (typeof PEOPLE_VIEWS)[number];

export function isPeopleView(value: unknown): value is PeopleView {
  return typeof value === "string" && (PEOPLE_VIEWS as readonly string[]).includes(value);
}

/** Owner / admin see the whole company; anyone else, or anyone limited to their own leads, only their own. */
export function ownPeopleOnly(auth: AuthContext): boolean {
  return !(auth.role === "owner" || auth.role === "admin") || shouldRestrictToSelf(auth.permissions);
}

/** `select` must embed `leads!inner(...)`: deleted leads are left out and the name search runs on them. */
export function buildPeopleQuery(
  db: ScopedClient,
  auth: AuthContext,
  filters: { view: PeopleView; channel?: OutreachChannel | null; search?: string | null },
  select: string,
  opts?: { count?: "exact"; head?: boolean }
) {
  let query = db.from("sequence_enrollments").select(select, opts).is("leads.deleted_at", null);
  if (ownPeopleOnly(auth)) query = query.eq("assigned_to", auth.userId);
  if (filters.channel) query = query.eq("channel", filters.channel);

  if (filters.view === "active") query = query.eq("status", "active");
  if (filters.view === "finished") query = query.eq("status", "completed");
  if (filters.view === "replied") query = query.eq("stop_reason", "replied");
  // stop_reason is usually empty, and "not equal" alone would drop those rows
  if (filters.view === "paused") query = query.eq("status", "paused").or("stop_reason.is.null,stop_reason.neq.replied");

  // every word must be in the first or the last name
  for (const word of (filters.search ?? "").slice(0, 100).split(/\s+/).filter(Boolean)) {
    const like = pgLike(word, "contains");
    query = query.or(`first_name.ilike.${like},last_name.ilike.${like}`, { referencedTable: "leads" });
  }
  return query;
}
