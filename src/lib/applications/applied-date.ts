import type { ScopedClient } from "@/lib/supabase/scoped";
import { createServiceClient } from "@/lib/supabase/server";
import { resolveTenantTz } from "@/lib/filters/tenant-tz";
import { appliedDateForStage, todayInTz, type AppliedStageLike } from "@/industries/education-consultancy/features/application-tracking/lib/applied-date";

/** EDGEX-233: today's date (YYYY-MM-DD) in the tenant's timezone. A failed read falls back to the default tz. */
export async function tenantToday(tenantId: string): Promise<string> {
  let tz = resolveTenantTz(null);
  try {
    const c = await createServiceClient();
    const { data } = await c.from("tenants").select("timezone").eq("id", tenantId).maybeSingle();
    tz = resolveTenantTz((data as { timezone?: string | null } | null)?.timezone);
  } catch {
    /* default tz */
  }
  return todayInTz(tz);
}

/** EDGEX-233: the applied_date a NEW application created at `stageId` gets (today, tenant tz) or undefined. */
export async function appliedDateForNewApplication(db: ScopedClient, stageId: string, tenantId: string): Promise<string | undefined> {
  const { data: stage } = await db.from("application_stages").select("slug, name, position, is_terminal, terminal_type, pipeline_id, is_submit_stage").eq("id", stageId).maybeSingle();
  const row = stage as (AppliedStageLike & { pipeline_id: string | null }) | null;
  if (!row || !row.pipeline_id) return undefined;
  const { data: peers } = await db.from("application_stages").select("slug, name, position, is_terminal, terminal_type, is_submit_stage").eq("pipeline_id", row.pipeline_id);
  return appliedDateForStage(row, (peers ?? []) as unknown as AppliedStageLike[], null, await tenantToday(tenantId));
}
