import type { ScopedClient } from "@/lib/supabase/scoped";

export const DEFAULT_TIME_ZONE = "Asia/Kathmandu";

/** The company's time zone; the default when it has none or it is not a real zone name. */
export async function loadTenantTimeZone(db: ScopedClient, tenantId: string): Promise<string> {
  // tenants has no tenant_id column, so this read bypasses the scoped filter and filters by id itself.
  const { data } = await db.raw().from("tenants").select("timezone").eq("id", tenantId).maybeSingle();
  const zone = (data as { timezone?: string | null } | null)?.timezone;
  if (!zone) return DEFAULT_TIME_ZONE;
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return zone;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}
