import type { ScopedClient } from "@/lib/supabase/scoped";

export const DEFAULT_TIME_ZONE = "Asia/Kathmandu";

/** The given zone, or the default when there is none or it is not a real zone name. */
export function safeTimeZone(zone: string | null | undefined): string {
  if (!zone) return DEFAULT_TIME_ZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}

export async function loadTenantTimeZone(db: ScopedClient, tenantId: string): Promise<string> {
  // tenants has no tenant_id column, so this read bypasses the scoped filter and filters by id itself.
  const { data } = await db.raw().from("tenants").select("timezone").eq("id", tenantId).maybeSingle();
  return safeTimeZone((data as { timezone?: string | null } | null)?.timezone);
}
