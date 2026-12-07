import type { AuthContext } from "@/lib/api/auth";
import { apiError, apiForbidden, apiValidationError } from "@/lib/api/response";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { isDesignId, isEmailId, readyEmail } from "@/industries/education-consultancy/features/email-templates/lib/templates";
import { fillInsByPart, fillPlaceholders, missingByPart, renderTemplateEmail, type TemplateBrand } from "@/industries/education-consultancy/features/email-templates/lib/render";
import { resolveUserNames } from "@/lib/supabase/queries";
import type { ScopedClient } from "@/lib/supabase/scoped";
import type { BrandedBrand } from "./template/branded-message";

// The ready-made email path of POST /api/v1/email/send (company-send.ts, no-reply sender only). Validates the `template` block,
// builds the placeholder values from the lead (never from the client), and renders the SAME pure renderer the pop-up's Preview uses.
// The brand always comes from the server (resolveNoReplySender), never from the request.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = Record<string, any>;

const MAX = { eyebrow: 120, heading: 300, cta_label: 80, signoff: 120, body_html: 200_000 };
const str = (v: unknown) => (typeof v === "string" ? v : null);


export interface TemplateValues {
  /** {{placeholder}} values; a key is absent when the lead has no such detail. */
  values: Record<string, string>;
  facts: { university?: string; country?: string; course?: string; intake?: string };
}

/** The signature person: the logged-in staff member who sends. null when they have no display name (then: "The {company} team"). */
export async function loadSenderName(userId: string): Promise<string | null> {
  const names = await resolveUserNames([userId]);
  const n = names.get(userId)?.trim();
  return n ? n : null;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * EDGEX-214: the NAME shown in the signature. Default = the logged-in sender. Only the OWNER may sign as another team member
 * (403 for anyone else, never silently ignored); the person must be an active member of this tenant (400 otherwise) with a display name.
 * The server decides: the browser only sends an id, never name text. From / Reply-To / the stored sender_user_id are NOT affected.
 * `signedAs` is the id to log when a different person was chosen.
 */
export async function resolveSignatureName(
  auth: AuthContext,
  db: ScopedClient,
  signAsUserId: unknown,
): Promise<{ name: string | null; signedAs: string | null } | Response> {
  if (signAsUserId === undefined || signAsUserId === null || signAsUserId === "" || signAsUserId === auth.userId) {
    return { name: await loadSenderName(auth.userId), signedAs: null };
  }
  if (auth.role !== "owner") return apiForbidden();
  if (typeof signAsUserId !== "string" || !UUID_RE.test(signAsUserId)) return apiError("BAD_REQUEST", "Pick a team member from the list", 400);
  const { data: member } = await db
    .raw()
    .from("tenant_users")
    .select("user_id")
    .eq("tenant_id", auth.tenantId)
    .eq("user_id", signAsUserId)
    .is("suspended_at", null)
    .maybeSingle<{ user_id: string }>();
  if (!member) return apiError("BAD_REQUEST", "That person is not an active member of this team", 400);
  const name = await loadSenderName(signAsUserId);
  if (!name) return apiError("BAD_REQUEST", "That team member has no name to sign with", 400);
  return { name, signedAs: signAsUserId };
}

/**
 * The placeholder values for a lead, read server-side: the lead's name, its most recently updated non-deleted application
 * (university, course, country with the lead's first destination as fallback, intake), the ASSIGNEE's display name as {{counselor}} (never the sender or the company; fallback removed
 * sender) and the company name. Used by the send AND by GET /api/v1/email/template-values, so the Preview shows what is sent.
 */
// {{counselor}} is the lead's ASSIGNEE only (never the sender or the company): no assignee, or no name, means it is missing.
export async function loadTemplateValues(db: ScopedClient, leadId: string | null, company: string): Promise<TemplateValues> {
  const values: Record<string, string> = { company };
  const facts: TemplateValues["facts"] = {};
  if (leadId) {
    const { data: lead } = await db
      .from("leads")
      .select("first_name, last_name, assigned_to, destinations, field_of_study, intake_term")
      .eq("id", leadId)
      .is("deleted_at", null)
      .maybeSingle<{ first_name: string | null; last_name: string | null; assigned_to: string | null; destinations: string[] | null; field_of_study: string | null; intake_term: string | null }>();
    if (lead) {
      if (lead.first_name) values.first_name = lead.first_name;
      if (lead.last_name) values.last_name = lead.last_name;
      const { data: app } = await db
        .from("applications")
        .select("university_name, program_name, country, countries, intake_term")
        .eq("lead_id", leadId)
        .is("deleted_at", null)
        .order("updated_at", { ascending: false })
        .limit(1)
        .maybeSingle<{ university_name: string | null; program_name: string | null; country: string | null; countries: string[] | null; intake_term: string | null }>();
      const country = app?.country || app?.countries?.[0] || lead.destinations?.[0] || "";
      if (app?.university_name) values.university = facts.university = app.university_name;
      // Latest application first; the lead's own fields are the backup when there is no application (read-only, no new columns).
      const course = app?.program_name || lead.field_of_study?.trim() || "";
      const intake = app?.intake_term || lead.intake_term?.trim() || "";
      if (course) values.course = facts.course = course;
      if (country) values.country = facts.country = country;
      if (intake) values.intake = facts.intake = intake;
      if (lead.assigned_to) {
        const names = await resolveUserNames([lead.assigned_to]);
        const n = names.get(lead.assigned_to);
        if (n) values.counselor = n;
      }
    }
  }
  return { values, facts };
}

export interface PreparedTemplateEmail {
  html: string;
  text: string;
  subject: string;
  /** What is stored on the thread: the typed message (body only), as today. */
  storedBodyHtml: string;
  /** EDGEX-214: the user id the signature was signed as, when it is not the sender (for the log line). */
  signedAs: string | null;
}

export async function prepareTemplateEmail(args: {
  auth: AuthContext;
  body: Body;
  /** The company sender or the no-reply sender (the only senders that may send a designed email). */
  isTemplateSender: boolean;
  leadId: string | null;
  db: ScopedClient;
  brand: BrandedBrand;
  mailingAddress: string | null;
  senderName: string;
  subject: string;
}): Promise<PreparedTemplateEmail | Response> {
  const { auth, body, db } = args;
  const t = body.template;
  if (!t || typeof t !== "object") return apiValidationError({ template: ["template must be an object"] });

  // 403: only the no-reply sender, only a new email, only where the feature is on.
  if (!args.isTemplateSender || body.reply_context || !getFeatureAccess(auth.industryId, FEATURES.EMAIL_TEMPLATES)) return apiForbidden();

  // 422: known lists, plain-text limits, a safe button link.
  if (!isEmailId(t.email_id)) return apiValidationError({ "template.email_id": ["Unknown ready email"] });
  if (!isDesignId(t.design)) return apiValidationError({ "template.design": ["Unknown design"] });
  const eyebrow = str(t.eyebrow) ?? "", heading = str(t.heading) ?? "", ctaLabel = str(t.cta_label) ?? "", signoff = str(t.signoff) ?? "";
  const bodyHtml = str(t.body_html);
  if (bodyHtml === null || bodyHtml.length > MAX.body_html) return apiValidationError({ "template.body_html": ["The message is missing or too long"] });
  if (eyebrow.length > MAX.eyebrow || heading.length > MAX.heading || ctaLabel.length > MAX.cta_label || signoff.length > MAX.signoff) {
    return apiValidationError({ template: ["A text field is too long"] });
  }
  const ctaUrl = (str(t.cta_url) ?? "").trim();
  if (ctaUrl && !/^https:\/\/[^\s"'<>]+$/i.test(ctaUrl) && !/^mailto:[^\s"'<>]+$/i.test(ctaUrl)) {
    return apiValidationError({ "template.cta_url": ["The button link must start with https:// or mailto:"] });
  }

  const { values, facts } = await loadTemplateValues(db, args.leadId, args.senderName);
  const sig = await resolveSignatureName(auth, db, body.sign_as_user_id);
  if (sig instanceof Response) return sig;
  const senderPerson = sig.name;

  const ready = readyEmail(t.email_id);
  const assetBase = (process.env.NEXT_PUBLIC_APP_URL ?? "").trim().replace(/\/+$/, "") || null;
  const brand: TemplateBrand = {
    name: args.brand.name, logoUrl: args.brand.logoUrl, color: args.brand.color, accent: args.brand.accent,
    helpEmail: args.brand.helpEmail, mailingAddress: args.mailingAddress, assetBase,
    links: args.brand.links ?? null, iconBase: args.brand.iconBase ?? null,
  };
  const rendered = renderTemplateEmail({
    design: t.design,
    content: { eyebrow, heading, bodyHtml, ctaLabel, ctaUrl, signoff, preheader: ready.preheader, preheaderFallback: ready.preheaderFallback },
    brand, facts, step: ready.step, showFacts: ready.facts, icon: ready.icon, banner: ready.banner,
    sender: { name: senderPerson }, values,
  });
  // [[fill-in]] markers left in the words (or the subject) must be replaced by a person first, and never reach a recipient.
  const emailParts = { subject: args.subject, eyebrow, heading, body: bodyHtml, cta: ctaLabel, signoff };
  const fillInParts = fillInsByPart(emailParts);
  if (fillInParts.length > 0 || rendered.fillIns.length > 0 || rendered.html.includes("[[")) {
    const text = fillInParts.length > 0
      ? fillInParts.map((f) => `Fill in: ${f.name} (in ${f.where.join(", ")}).`).join(" ")
      : `Fill in: ${rendered.fillIns.join(", ") || "the highlighted words"}.`;
    return apiValidationError({ template: [text] });
  }
  // A placeholder the lead has no value for must never be sent as "an offer from ."
  const subjectFilled = fillPlaceholders(args.subject, values);
  const missingParts = missingByPart(emailParts, values);
  if (missingParts.length > 0) {
    const parts: string[] = [];
    if (missingParts.some((m) => m.name === "counselor")) {
      const c = missingParts.find((m) => m.name === "counselor")!;
      parts.push(`Assign a counsellor to this lead first, or delete {{counselor}} from: ${c.where.join(", ")}.`);
    }
    for (const m of missingParts.filter((x) => x.name !== "counselor")) {
      parts.push(`{{${m.name}}} is still in: ${m.where.join(", ")}. Delete it there or type the real words (this lead has no value for it).`);
    }
    return apiValidationError({ template: [parts.join(" ")] });
  }
  return { html: rendered.html, text: rendered.text, subject: subjectFilled, storedBodyHtml: fillPlaceholders(bodyHtml, values, true), signedAs: sig.signedAs };
}
