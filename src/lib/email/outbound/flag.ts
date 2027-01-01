import { scopedClientForTenant } from "@/lib/supabase/scoped";

// Environment-wide kill switch. Default OFF — mirrors src/lib/sms/flag.ts.
export function isEmailOutboundEnabled(): boolean {
  return process.env.EMAIL_OUTBOUND_ENABLED === "true";
}

// INVERTED on purpose, exactly like isSmsSandbox(): the safe state must be the
// DEFAULT, because the failure mode of getting this wrong is mailing 16,684
// real students. Any env that does not explicitly set EMAIL_OUTBOUND_SANDBOX=false
// stays sandboxed (see env-guard.ts).
//
// IMPORTANT — this is a RECIPIENT REDIRECT, not a send-suppressor. Sandboxed
// mode still calls the real Resend API (see env-guard.ts's applyEmailEnvGuard)
// — it only rewrites the To: address and prefixes the subject. Whether a real
// network call to Resend happens at all is decided separately, by
// EMAIL_TRANSPORT (outbound/transport.ts) — that is the actual send/no-send
// switch. Conflating the two is exactly what caused F3
// (docs/BLAST-FINDINGS-2026-09-06.md): a sandboxed local run still burned real
// Resend quota from the production domain, because nothing here ever stopped
// the provider call.
export function isEmailOutboundSandbox(): boolean {
  return process.env.EMAIL_OUTBOUND_SANDBOX !== "false";
}

interface TenantEmailSettingsRow {
  bulk_email_enabled?: boolean | null;
}

// Per-tenant grant, layered on top of the env kill switch. Reads
// tenant_email_settings.bulk_email_enabled directly — a real column, not an
// entitlement_overrides key, because tenant_email_settings already exists and
// is where every other sending decision for a tenant lives (§4.1 brief).
// `throwOnReadError` is for unattended sends, where "could not read" must not be taken as "turned off".
export async function isBulkEmailEnabledForTenant(tenantId: string, { throwOnReadError = false } = {}): Promise<boolean> {
  if (!isEmailOutboundEnabled()) return false;

  const db = await scopedClientForTenant(tenantId);
  const { data, error } = await db
    .from("tenant_email_settings")
    .select("bulk_email_enabled")
    .maybeSingle();
  if (error && throwOnReadError) throw new Error(`could not read the email settings: ${error.message}`);

  return (data as TenantEmailSettingsRow | null)?.bulk_email_enabled === true;
}
