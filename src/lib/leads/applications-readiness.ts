import type { SupabaseClient } from "@supabase/supabase-js";
import { checkLeadProfileCompleteness } from "@/lib/leads/profile-completeness";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import type { AuthContext } from "@/lib/api/auth";
import { createLeadNote } from "@/lib/leads/create-lead-note";
import { logger } from "@/lib/logger";

/**
 * Single source of truth for "is this lead ready for Applications?" (client request,
 * Admizz 2026-11-01). A lead may move into the Applications stage — and an application
 * may be created — only when ALL of these hold:
 *
 *  1. Processing fee entered. A counsellor's report ("claimed") is enough; the work
 *     does NOT wait for an owner/admin to verify it. (The admin still gets the
 *     notification and can confirm/reject — that flow is unchanged.) A fee the admin
 *     rejected ("unpaid") or one never entered fails this check.
 *  2. Basic info complete — only what the consent form needs (name / email / phone / study info + the
 *     fields behind the consent template's placeholders). Documents are NOT required (Admizz, 2026-11-05).
 *  3. Consent signed — only when the tenant has an ACTIVE consent template.
 *
 * Stage moves: nobody bypasses this (owner/admin included). Application CREATE is the one exception —
 * EDGEX-183: a user whose role is exactly "owner" skips the three create-time checks (see
 * `ownerBypassesApplicationGates`), with an audit note on the lead. Keep every caller on this helper so
 * the rule can't drift between the stage-move paths and the application-create paths.
 */

/**
 * Does the Applications gate apply to this tenant's industry? One answer for every caller (the move itself,
 * the bulk move, and the pre-check route) so they can never disagree. Follows the feature registry — if
 * application tracking is ever shared with another industry, the gate follows it everywhere at once.
 */
export function applicationsGateApplies(industryId: string | null | undefined): boolean {
  return getFeatureAccess(industryId, FEATURES.APPLICATION_TRACKING);
}

/** Fee statuses that satisfy the gate. "claimed" = reported by a counsellor, unverified. */
export const FEE_SATISFIED_STATUSES = ["claimed", "paid", "waiver"] as const;

export function isFeeEntered(status: string | null | undefined): boolean {
  return !!status && (FEE_SATISFIED_STATUSES as readonly string[]).includes(status);
}

/** True when the lead's processing fee is entered (claimed / paid / waiver). */
export async function checkProcessingFeeEntered(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: SupabaseClient<any>,
  tenantId: string,
  leadId: string,
  /** In-flight request values; a fee status sent in the same request wins over the stored one. */
  pending?: Record<string, unknown>,
): Promise<boolean> {
  if (pending && pending.pre_app_fee_status !== undefined) {
    return isFeeEntered(pending.pre_app_fee_status as string | null);
  }
  const { data } = await supabase
    .from("leads")
    .select("pre_app_fee_status")
    .eq("id", leadId)
    .eq("tenant_id", tenantId)
    .maybeSingle();
  return isFeeEntered((data as { pre_app_fee_status: string | null } | null)?.pre_app_fee_status);
}

export interface ApplicationsReadiness {
  ready: boolean;
  /** Human-readable labels of what is still missing, e.g. "Processing fee", "Consent signed". */
  missing: string[];
}

export function applicationsGateMessage(missing: string[]): string {
  return `Before moving to Applications, complete: ${missing.join(", ")}.`;
}

export async function checkApplicationsReadiness(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: SupabaseClient<any>,
  tenantId: string,
  leadId: string,
  /**
   * Values from the request that is moving the lead (the PATCH body). Fee and basic-info
   * fields sent in the same request count — otherwise "set the fee and move to Applications"
   * in one call would be judged against the stale stored values.
   */
  pending?: Record<string, unknown>,
): Promise<ApplicationsReadiness> {
  const missing: string[] = [];

  // 1. Processing fee
  if (!(await checkProcessingFeeEntered(supabase, tenantId, leadId, pending))) missing.push("Processing fee");

  // 2. Basic info
  const profile = await checkLeadProfileCompleteness(supabase, tenantId, leadId, pending);
  if (!profile.complete) missing.push(`Basic info (${profile.missing.join(", ")})`);

  // 3. Consent — only if the tenant has an active consent template
  const { data: tpl } = await supabase
    .from("consent_templates")
    .select("is_active")
    .eq("tenant_id", tenantId)
    .maybeSingle();
  if ((tpl as { is_active: boolean } | null)?.is_active) {
    const { data: signed } = await supabase
      .from("lead_consents")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("lead_id", leadId)
      .eq("status", "signed")
      .is("deleted_at", null)
      .limit(1)
      .maybeSingle();
    if (!signed) missing.push("Consent signed");
  }

  return { ready: missing.length === 0, missing };
}

/**
 * EDGEX-183 — owners may create an application without signed consent, a complete profile or a processing
 * fee. Decided on the role string ONLY (so any future owner gets it automatically): not an email, not a user
 * id, and deliberately NOT isOwnerOrAdmin — admins, branch managers, counsellors and viewers stay blocked.
 * Single source of truth for both application-create routes.
 */
export function ownerBypassesApplicationGates(auth: Pick<AuthContext, "role">): boolean {
  return auth.role === "owner";
}

/** Labels for the checks an owner actually skipped, as they read in the audit note. */
export const OWNER_BYPASS_LABELS = {
  consent: "signed consent",
  profile: "complete profile",
  fee: "processing fee",
} as const;

/**
 * Record ONE note on the lead's activity history when an owner created an application past a check that WOULD
 * have blocked. Reuses `createLeadNote` (lead_notes + the `lead.note_added` audit entry the Activity tab
 * renders) — no new table. Best effort: a failure here must never fail the application create.
 */
export async function recordOwnerGateBypass(
  auth: AuthContext,
  leadId: string,
  skipped: string[],
  requestId: string,
  /** What the owner did past the check; "created" for the two create routes, EDGEX-270 adds "moved forward". */
  action: "created" | "moved forward" = "created",
): Promise<void> {
  if (skipped.length === 0) return;
  try {
    const outcome = await createLeadNote(
      auth,
      leadId,
      { content: `Application ${action} by ${auth.email} without ${skipped.join(" / ")}` },
      { requestId },
    );
    if (outcome.kind !== "ok") {
      logger.error({ requestId, leadId, outcome: outcome.kind }, "Owner gate-bypass note not recorded");
    }
  } catch (err) {
    logger.error({ err, requestId, leadId }, "Owner gate-bypass note failed");
  }
}
