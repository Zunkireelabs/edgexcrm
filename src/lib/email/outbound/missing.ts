// Who is on a campaign's list and who is still missing from it. The runner and "Send to missing people" both read this,
// so the number shown and the people emailed follow the same rules (EDGEX-330).
import { scopedClientForTenant } from "@/lib/supabase/scoped";
import { fetchAllRows, type PageResult } from "@/lib/supabase/paginate";
import type { AudienceRow } from "@/lib/email/outbound/audience";

const DEFAULT_MAX_RECIPIENTS_PER_BLAST = 2000;
const SAME_SUBJECT_DAYS = 30;
/** Rows of another campaign that mean the person got it, or is about to. */
const GOT_IT = ["queued", "sending", "sent", "delivered", "complained"];

export const LEFTOVER = {
  maybeSent: "This may already have been sent, so it was not sent again.",
  sameSubject: "Not sent: they got this subject in another campaign in the last 30 days.",
  noLongerMatches: "Not sent: they no longer match this campaign or have unsubscribed.",
  notChecked: "Not sent: the campaign could not be checked again.",
};

export interface SavedRow {
  id: string;
  lead_id: string | null;
  to_email: string;
  status: string;
  created_at: string;
}

/** The people already on the campaign's list. Throws when it cannot be read. */
export async function loadSavedRows(tenantId: string, blastId: string): Promise<SavedRow[]> {
  const db = await scopedClientForTenant(tenantId);
  return fetchAllRows<SavedRow>((offset, limit) =>
    db
      .from("email_messages")
      .select("id, lead_id, to_email, status, created_at")
      .eq("source", "blast")
      .eq("source_id", blastId)
      .order("id", { ascending: true })
      .range(offset, offset + limit - 1) as unknown as Promise<PageResult<SavedRow>>
  );
}

/** Who in the audience is not saved yet, by person and by address: nobody gets the same campaign twice. */
export function notSaved(rows: AudienceRow[], saved: SavedRow[]): AudienceRow[] {
  const leads = new Set(saved.map((r) => r.lead_id));
  const emails = new Set(saved.map((r) => r.to_email));
  return rows.filter((r) => !leads.has(r.leadId) && !emails.has(r.email));
}

/** Rows a finished campaign left 'queued' before `since`: never emailed. */
export function leftoverQueued(saved: SavedRow[], since: number): SavedRow[] {
  return saved.filter((r) => r.status === "queued" && Date.parse(r.created_at) < since);
}

/** The most people one campaign may hold. Throws when it cannot be read. */
export async function loadRecipientLimit(tenantId: string): Promise<number> {
  const db = await scopedClientForTenant(tenantId);
  const { data, error } = await db.from("tenant_email_settings").select("max_recipients_per_blast").maybeSingle();
  if (error) throw new Error(`could not read the recipient limit: ${error.message}`);
  return (data as { max_recipients_per_blast?: number } | null)?.max_recipients_per_blast ?? DEFAULT_MAX_RECIPIENTS_PER_BLAST;
}

export const SAME_SUBJECT_BUILDING = "Another campaign with this subject is still making its list. Try again in a few minutes.";

/**
 * Whether another campaign with this subject is still making its list: its people are not saved yet, so they cannot be
 * left out. With `since` (this campaign's started_at) only an earlier one counts, ties by id, so two never wait for
 * each other. Throws when unreadable.
 */
export async function isSameSubjectBuilding(tenantId: string, blast: { id: string; subject_template: string }, since?: string): Promise<boolean> {
  const db = await scopedClientForTenant(tenantId);
  const { data, error } = await db
    .from("email_blasts")
    .select("id, subject_template, recipients_total, started_at")
    .eq("status", "queued")
    .is("deleted_at", null);
  if (error) throw new Error(`could not read the other campaigns: ${error.message}`);
  const mine = Date.parse(since ?? "");
  return ((data ?? []) as unknown as { id: string; subject_template: string; recipients_total: number | null; started_at: string | null }[]).some(
    (c) =>
      c.id !== blast.id &&
      !((c.recipients_total ?? 0) > 0) &&
      c.subject_template.trim() === blast.subject_template.trim() &&
      (!since || Date.parse(c.started_at ?? "") < mine || (Date.parse(c.started_at ?? "") === mine && c.id < blast.id))
  );
}

/** Addresses that got this subject in another campaign lately, and those campaigns' names. Throws when unreadable. */
async function loadSameSubject(tenantId: string, blastId: string, subject: string) {
  const db = await scopedClientForTenant(tenantId);
  const since = new Date(Date.now() - SAME_SUBJECT_DAYS * 86_400_000).toISOString();
  const { data, error } = await db.from("email_blasts").select("id, name, subject_template").is("deleted_at", null).gte("started_at", since);
  if (error) throw new Error(`could not read the other campaigns: ${error.message}`);
  const others = ((data ?? []) as unknown as { id: string; name: string; subject_template: string }[]).filter(
    (c) => c.id !== blastId && c.subject_template.trim() === subject.trim()
  );

  const campaignsByEmail = new Map<string, string[]>();
  for (const other of others) {
    const rows = await fetchAllRows<{ to_email: string }>((offset, limit) =>
      db
        .from("email_messages")
        .select("to_email")
        .eq("source", "blast")
        .eq("source_id", other.id)
        .in("status", GOT_IT)
        .order("id", { ascending: true })
        .range(offset, offset + limit - 1) as unknown as Promise<PageResult<{ to_email: string }>>
    );
    for (const r of rows) campaignsByEmail.set(r.to_email, [...(campaignsByEmail.get(r.to_email) ?? []), other.name]);
  }
  return campaignsByEmail;
}

/**
 * Who a second send emails: new rows for `sendable` (and `suppressed`, kept as a record), plus the `leftovers` still
 * queued from before. The audience, minus this campaign's list, minus who got the same subject lately. A leftover that
 * is no longer in the audience, or got the subject elsewhere, is in `dropped` with its reason.
 */
export async function findMissing(
  tenantId: string,
  blast: { id: string; subject_template: string },
  audience: { sendable: AudienceRow[]; suppressed: AudienceRow[] },
  saved: SavedRow[],
  since: number
) {
  const sameSubject = await loadSameSubject(tenantId, blast.id, blast.subject_template);
  const notOnList = { sendable: notSaved(audience.sendable, saved), suppressed: notSaved(audience.suppressed, saved) };
  const fresh = (r: AudienceRow) => !sameSubject.has(r.email);

  const mailable = new Set(audience.sendable.map((r) => r.email));
  const unsubscribed = new Set(audience.suppressed.map((r) => r.email));
  const leftovers: SavedRow[] = [];
  const dropped: { row: SavedRow; reason: string }[] = [];
  for (const row of leftoverQueued(saved, since)) {
    if (sameSubject.has(row.to_email)) dropped.push({ row, reason: LEFTOVER.sameSubject });
    else if (!mailable.has(row.to_email)) dropped.push({ row, reason: LEFTOVER.noLongerMatches });
    else leftovers.push(row);
  }

  // "Already on the list" is only those the campaign is done with: queued and sending rows are counted on their own.
  const open = new Set(saved.filter((r) => r.status === "queued" || r.status === "sending").map((r) => r.to_email));
  const everyone = [...audience.sendable, ...audience.suppressed];
  const newPeople = new Set([...notOnList.sendable, ...notOnList.suppressed]);
  const gotElsewhere = [
    ...[...newPeople].filter((r) => !fresh(r)).map((r) => r.email),
    ...dropped.filter((d) => d.reason === LEFTOVER.sameSubject).map((d) => d.row.to_email),
  ];
  return {
    sendable: notOnList.sendable.filter(fresh),
    suppressed: notOnList.suppressed.filter(fresh),
    leftovers,
    dropped,
    onList: everyone.filter((r) => !newPeople.has(r) && !open.has(r.email)).length,
    unsubscribedLeftovers: dropped.filter((d) => d.reason === LEFTOVER.noLongerMatches && unsubscribed.has(d.row.to_email)).length,
    maybeSent: saved.filter((r) => r.status === "sending").length,
    sameSubject: gotElsewhere.length,
    sameSubjectCampaigns: [...new Set(gotElsewhere.flatMap((email) => sameSubject.get(email)!))],
  };
}
