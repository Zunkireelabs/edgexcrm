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
  channel?: string | null;
  campaign?: string | null;
  /** What the lead said when asked how they heard of us, already worded (see heardFromLabel). */
  heardFrom?: string | null;
  /** The affiliate the lead came through, already worded: "Name (CODE)", or just the code when the register has no name for it. */
  affiliate?: string | null;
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
  if (typeof form === "string" && form.trim()) return `via the ${form.trim()} form`;
  if (via === "public_form") return "via a form";
  if (via === "public_api") return "via the API";
  if (via === "integration") return "via an integration";
  return null;
}

/** "via the X form · Source: Facebook · Heard from: Social media (Instagram) · Affiliate: Name (CODE) · Channel: Paid · Campaign: UK" (each part only when known). null when nothing is known. */
export function creationDetailText(d: CreationDetail | undefined, includeSource: boolean): string | null {
  if (!d) return null;
  const clean = (v: string | null | undefined) => (v && v.trim() ? v.trim() : null);
  const rest = [
    includeSource && clean(d.source) ? `Source: ${clean(d.source)}` : null,
    clean(d.heardFrom) ? `Heard from: ${clean(d.heardFrom)}` : null,
    clean(d.affiliate) ? `Affiliate: ${clean(d.affiliate)}` : null,
    clean(d.channel) ? `Channel: ${clean(d.channel)}` : null,
    clean(d.campaign) ? `Campaign: ${clean(d.campaign)}` : null,
  ].filter(Boolean).join(" · ");
  const how = clean(d.how);
  if (!how && !rest) return null;
  return (how ?? "") + (rest ? (how ? " · " : "· ") + rest : "");
}

export function ensureCreationEvent(
  feed: PreviewActivity[],
  opts: { createdAt: string; sourceLabel: string | null; detail?: CreationDetail },
): PreviewActivity[] {
  const real = feed.filter((e) => e.kind === "created");
  const others = feed.filter((e) => e.kind !== "created");
  // Prefer the audit row that has a person on it, else the first one; drop the rest.
  const keep = real.find((e) => e.actor_id) ?? real[0] ?? {
    id: "created-synthetic",
    at: opts.createdAt,
    actor_id: null,
    actor_name: null,
    source: opts.sourceLabel?.trim() || "Imported",
    kind: "created",
    verb: CREATION_VERB,
    object: null,
    snippet: null,
  };
  // When the entry already names the source as its actor (a made-up one, or a form submission with no person), the detail
  // line leaves "Source:" out so it is not said twice.
  const sourceIsActor = keep.id === "created-synthetic" || !!keep.source;
  return [...others, { ...keep, verb: CREATION_VERB, object: creationDetailText(opts.detail, !sourceIsActor) }];
}
