import type { PreviewActivity } from "../use-preview-data";

/**
 * A lead's creation is always an event (Attio: "Attio system created Person"). In the preview it reads
 * "{actor} created the lead" whether it came from the audit log or is synthesized from leads.created_at.
 * Never two of them: an audit creation row wins over a synthetic one.
 */
export const CREATION_VERB = "created the lead";

/** An audit row that records the lead's creation (a first submission, a manual create, or a plain create). */
export function isCreationAudit(
  kind: string,
  changes: Record<string, { old: unknown; new: unknown }> | null | undefined,
): boolean {
  if (kind === "created") return true;
  return kind === "submission" && changes?.is_first?.new === true;
}

/** What the creation entry says beyond "created the lead": how it was made and where it came from. */
export interface CreationDetail {
  how?: string | null;
  source?: string | null;
  /** The person who referred the lead (a check-in referral); said right after the source, instead of "Campaign". */
  referredBy?: string | null;
  channel?: string | null;
  campaign?: string | null;
  /** What the lead said when asked how they heard of us, already worded (see heardFromLabel). */
  heardFrom?: string | null;
  /** The affiliate the lead came through, already worded: "Name (CODE)", or just the code when the register has no name for it. */
  affiliate?: string | null;
  /** "not recorded" when no person is on the creation row and the history was really looked at (set by ensureCreationEvent, not by callers). */
  addedBy?: string | null;
}

/**
 * A check-in referral saves the referrer's name in intake_campaign. Only that case (raw channel `check_in` AND raw source `referral`) is
 * "Referred by"; on any other lead the value can be a real campaign, so it stays "Campaign". Pass the RAW values, not display labels.
 */
export function splitReferrer(
  raw: { medium?: string | null; source?: string | null },
  campaign: string | null | undefined,
): { referredBy: string | null; campaign: string | null } {
  const c = campaign?.trim() || null;
  return raw.medium === "check_in" && raw.source === "referral" ? { referredBy: c, campaign: null } : { referredBy: null, campaign: c };
}

/** "Name (CODE)" when the affiliate register knows the code, else the bare code, else null (the lead has no affiliate code). */
export function affiliateLabel(name: string | null | undefined, refCode: string | null | undefined): string | null {
  const code = refCode?.trim();
  if (!code) return null;
  const n = name?.trim();
  return n ? `${n} (${code})` : code;
}

/** The website's "hear about" answer, worded for the timeline: "Student referral: Ram Sharma" -> "Student referral (Ram Sharma)", a bare "Seminar / Event" stays, blank -> null. Splits on the FIRST ": " only. */
export function heardFromLabel(raw: string | null | undefined): string | null {
  const v = raw?.trim();
  if (!v) return null;
  const i = v.indexOf(": ");
  if (i < 0) return v;
  const head = v.slice(0, i).trim();
  const tail = v.slice(i + 2).trim();
  if (!head) return tail || null;
  return tail ? `${head} (${tail})` : head;
}

/** How a lead was created, from its creation audit row's changes: "manually", "via the <form> form", "via the API"… */
export function creationHow(changes: Record<string, { old: unknown; new: unknown }> | null | undefined): string | null {
  const via = changes?.created_via?.new;
  const form = changes?.form_name?.new;
  if (via === "manual") return "manually";
  if (typeof form === "string" && form.trim()) {
    const name = form.trim();
    return /\bform$/i.test(name) ? `via the ${name}` : `via the ${name} form`;
  }
  if (via === "public_form") return "via a form";
  if (via === "public_api") return "via the API";
  if (via === "integration") return "via an integration";
  // Leads made from a chat (createChatLead saves the channel on the creation row).
  const source = changes?.source?.new;
  if (source === "whatsapp_chat") return "from WhatsApp message";
  if (source === "website_chat") return "from website chat";
  return null;
}

/** "via the X form · Source: Facebook · Referred by: Ram · Heard from: Social media (Instagram) · Affiliate: Name (CODE) · Channel: Paid · Campaign: UK · Added by: not recorded" (each part only when known). null when nothing is known. */
export function creationDetailText(d: CreationDetail | undefined): string | null {
  if (!d) return null;
  const clean = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);
  const rest = [
    clean(d.source) ? `Source: ${clean(d.source)}` : null,
    clean(d.referredBy) ? `Referred by: ${clean(d.referredBy)}` : null,
    clean(d.heardFrom) ? `Heard from: ${clean(d.heardFrom)}` : null,
    clean(d.affiliate) ? `Affiliate: ${clean(d.affiliate)}` : null,
    clean(d.channel) ? `Channel: ${clean(d.channel)}` : null,
    clean(d.campaign) ? `Campaign: ${clean(d.campaign)}` : null,
    clean(d.addedBy) ? `Added by: ${clean(d.addedBy)}` : null,
  ].filter(Boolean).join(" · ");
  const how = clean(d.how);
  if (!how && !rest) return null;
  return (how ?? "") + (rest ? (how ? " · " : "· ") + rest : "");
}

/** One lead writes its creation rows within seconds of each other; rows further apart belong to different leads. */
const sameMoment = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) <= 60_000;

/**
 * The one creation row the entry is written from: the oldest with a person, else the oldest. On a merged lead pass `ownAt`
 * (its created_at) so the row is the kept lead's own; the person and the "how" must come from the same one.
 */
export function pickCreationRow<T>(rows: readonly T[], at: (row: T) => string, person: (row: T) => unknown, ownAt?: string): T | undefined {
  const oldestFirst = rows.filter((r) => !ownAt || sameMoment(at(r), ownAt)).sort((a, b) => at(a).localeCompare(at(b)));
  return oldestFirst.find((r) => person(r)) ?? oldestFirst[0];
}

/** How each merged-in lead came in: one line per moment, preferring the row that names a person. */
function duplicateEntries(rows: readonly PreviewActivity[], keptAt: string): PreviewActivity[] {
  const picked: PreviewActivity[] = [];
  for (const row of rows.filter((r) => !sameMoment(r.at, keptAt)).sort((a, b) => a.at.localeCompare(b.at))) {
    const i = picked.findIndex((p) => sameMoment(p.at, row.at));
    if (i < 0) picked.push(row);
    else if (!picked[i].actor_id && row.actor_id) picked[i] = row;
  }
  return picked.map((r) =>
    r.actor_id
      ? { ...r, kind: "submission", verb: "created a duplicate lead, merged into this one" }
      : { ...r, kind: "submission", source: "Duplicate lead", verb: "came in, merged into this one", object: [r.object, "Added by: not recorded"].filter(Boolean).join(" · ") },
  );
}

export function ensureCreationEvent(
  feed: PreviewActivity[],
  opts: {
    createdAt: string;
    sourceLabel: string | null;
    detail?: CreationDetail;
    /** True only when the caller loaded the lead's WHOLE history (or its oldest rows), so "no creation row" really means nobody was recorded. */
    historyComplete?: boolean;
    /** The history holds a merge: show how the other lead came in too. */
    merged?: boolean;
  },
): PreviewActivity[] {
  const real = feed.filter((e) => e.kind === "created");
  const ownAt = opts.merged ? opts.createdAt : undefined;
  const own = pickCreationRow(real, (e) => e.at, (e) => e.actor_id, ownAt);
  const others = [...feed.filter((e) => e.kind !== "created"), ...(opts.merged ? duplicateEntries(real, own?.at ?? opts.createdAt) : [])];
  // One creation row is kept (see pickCreationRow); the rest are dropped.
  const keep = own ?? {
    id: "created-synthetic",
    at: opts.createdAt,
    actor_id: null,
    actor_name: null,
    source: null,
    kind: "created",
    verb: CREATION_VERB,
    object: null,
    snippet: null,
  };
  if (keep.actor_id) return [...others, { ...keep, verb: CREATION_VERB, object: creationDetailText(opts.detail) }];
  // No person on it: it reads "Lead created · Source: … · Added by: not recorded" (the source always goes in the detail, never in a person's slot).
  // "Added by: not recorded" is only true when we saw a creation row without a person, or really looked at the whole history; when the
  // detail already says how it came in (form, API, integration) there is nothing to add.
  const d: CreationDetail = { ...opts.detail };
  if (!d.source?.trim()) d.source = "not recorded";
  if (!d.how?.trim() && (own || opts.historyComplete)) d.addedBy = "not recorded";
  return [...others, { ...keep, source: "Lead", verb: "created", object: creationDetailText(d) }];
}
