import { INDUSTRIES } from "@/industries/_registry";
import { isBulkEmailEnabledForTenant } from "@/lib/email/outbound/flag";
import { isSmsEnabledForTenant } from "@/lib/sms/flag";
import type { OutreachChannel } from "./channel";

/** Can EdgeX send on this channel for this company at all? (A person's own SMS permission is a separate check.) */
export async function edgexSends(industryId: string | null, tenantId: string, channel: OutreachChannel): Promise<boolean> {
  if (industryId !== INDUSTRIES.EDUCATION_CONSULTANCY) return false;
  return channel === "sms" ? isSmsEnabledForTenant(tenantId) : isBulkEmailEnabledForTenant(tenantId);
}
