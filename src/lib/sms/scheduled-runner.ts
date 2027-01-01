// Starts SMS campaigns scheduled for later (src/instrumentation.ts, about every 30s). It never changes the status of
// a campaign it sends: it only emits sms/blast.send, and the job claims it. So a lost event or a restart just means the
// next pass tries again. The event id holds the same for 15 minutes, which drops the 30s repeats; a run that died
// before claiming gets another try in the next period, and the claim makes any extra run exit.
import { inngest } from "@/lib/inngest/client";
import { createServiceClient } from "@/lib/supabase/server";
import { scopedClientForTenant } from "@/lib/supabase/scoped";
import { isSmsEnabled, isSmsEnabledForTenant } from "./flag";
import { SCHEDULE_MAX_LATE_MS } from "@/lib/outbound/schedule-time";
import { createNotifications, getTenantAdminRecipients, NotificationTypes } from "@/lib/notifications";
import { logger } from "@/lib/logger";

const RETRY_PERIOD_MS = 15 * 60 * 1000;

interface DueRow {
  id: string;
  tenant_id: string;
  name: string;
  scheduled_for: string;
  reserved_credits: number | null;
}

/** Same rule as email: the campaign fails, nothing is sent, the credits go back and owners/admins are told. */
async function failBeforeSending(row: DueRow, reason: string): Promise<void> {
  const db = await scopedClientForTenant(row.tenant_id);
  const { data: failed } = await db
    .from("sms_blasts")
    .update({ status: "failed", actual_credits: 0, completed_at: new Date().toISOString() })
    .eq("id", row.id)
    .eq("status", "scheduled")
    .eq("scheduled_for", row.scheduled_for) // a change of time that landed first wins
    .select("id")
    .maybeSingle();
  if (!failed) return;

  await db.from("sms_messages").update({ status: "cancelled" }).eq("blast_id", row.id).in("status", ["queued", "deferred"]);
  const { error } = await db.rpc("sms_credits_settle", { p_ref_id: row.id, p_reserved: row.reserved_credits ?? 0, p_actual: 0, p_ref_type: "sms_blast" });
  // sms-credit-reaper settles a failed campaign that has no settle row.
  if (error) logger.error({ err: error, blastId: row.id }, "[sms-scheduled] settle failed");

  const userIds = await getTenantAdminRecipients(await createServiceClient(), row.tenant_id);
  await createNotifications(
    userIds.map((userId) => ({
      tenantId: row.tenant_id,
      userId,
      type: NotificationTypes.SMS_CAMPAIGN_FAILED,
      title: "Campaign not sent",
      message: `"${row.name}" was not sent. ${reason}`,
      link: `/sms/${row.id}`,
    }))
  );
}

export async function runDueSmsBlasts(): Promise<void> {
  // A server with SMS switched off altogether (a dev machine pointed at a shared database) must not touch, let alone
  // fail, anyone's campaigns. If it stays off for over a day they are failed as late once it is back on.
  if (!isSmsEnabled()) return;
  const service = await createServiceClient();
  const { data, error } = await service
    .from("sms_blasts")
    .select("id, tenant_id, name, scheduled_for, reserved_credits")
    .eq("status", "scheduled")
    .lte("scheduled_for", new Date().toISOString())
    .is("deleted_at", null);
  if (error) throw new Error(`could not look for due SMS campaigns: ${error.message}`);

  for (const row of (data ?? []) as unknown as DueRow[]) {
    try {
      if (Date.now() - Date.parse(row.scheduled_for) > SCHEDULE_MAX_LATE_MS) {
        await failBeforeSending(row, "This missed its scheduled time by more than a day, so it was not sent.");
      } else if (!(await isSmsEnabledForTenant(row.tenant_id, { throwOnReadError: true }))) {
        await failBeforeSending(row, "SMS is turned off for your company.");
      } else {
        await inngest.send({
          id: `sms-blast-${row.id}-${Date.parse(row.scheduled_for)}-${Math.floor((Date.now() - Date.parse(row.scheduled_for)) / RETRY_PERIOD_MS)}`,
          name: "sms/blast.send",
          data: { tenantId: row.tenant_id, blastId: row.id, scheduledFor: row.scheduled_for },
        });
      }
    } catch (err) {
      logger.error({ err, tenantId: row.tenant_id, blastId: row.id }, "[sms-scheduled] failed to start a scheduled campaign");
    }
  }
}
