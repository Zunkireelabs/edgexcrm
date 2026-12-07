import type { AuthContext } from "@/lib/api/auth";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { loadSenderName } from "./template-send";
import { renderBrandedReply, type BrandedBrand } from "./template/branded-message";

// The light look for replies (Gmail and the company address), education only. POST /api/v1/email/send accepts
// `reply_style: "branded" | "plain"`; absent means plain, so clients that don't know the flag send exactly what they always did.
// The brand always comes from the server, never from the request.

export type ReplyStyle = "branded" | "plain";

/** absent/null → "plain"; a known value → itself; anything else → null (the route answers 422). */
export function parseReplyStyle(v: unknown): ReplyStyle | null {
  if (v === undefined || v === null) return "plain";
  return v === "branded" || v === "plain" ? v : null;
}

/** Branded only for a REPLY, only where the email-templates feature is on (education). Everything else stays plain. */
export function wantsBrandedReply(auth: AuthContext, style: ReplyStyle, isReply: boolean): boolean {
  return style === "branded" && isReply && getFeatureAccess(auth.industryId, FEATURES.EMAIL_TEMPLATES);
}

/** The finished light reply (html + text). The signature is the logged-in sender. */
export async function prepareBrandedReply(args: {
  auth: AuthContext;
  bodyHtml: string;
  subject: string;
  brand: BrandedBrand;
  mailingAddress: string | null;
  /** EDGEX-214: the already-resolved signature name (resolveSignatureName). Absent = the logged-in sender, as before. */
  senderName?: string | null;
}): Promise<{ html: string; text: string }> {
  const senderName = args.senderName !== undefined ? args.senderName : await loadSenderName(args.auth.userId);
  return renderBrandedReply({ bodyHtml: args.bodyHtml, brand: args.brand, senderName, mailingAddress: args.mailingAddress, title: args.subject });
}
