// EDGEX-280: Chatwoot tells us the moment the visitor's contact changes (name, WhatsApp number, country), so the lead is made when the
// LAST detail is saved, not on the visitor's next message (which may never come).
import type { createServiceClient } from "@/lib/supabase/server";
import { logger } from "@/lib/logger";
import type { ChatwootContactUpdate } from "../adapters/chatwoot";
import { ensureLeadForConversation, refreshContactDetails, type ContactRow } from "../process-inbound";

type Db = Awaited<ReturnType<typeof createServiceClient>>;

/** Copies the new details onto this contact's chats in this channel (tenant-scoped) and makes the lead once name + country + phone/email are there. Never throws. */
export async function applyChatwootContactUpdate(db: Db, channel: { id: string; tenant_id: string }, c: ChatwootContactUpdate): Promise<void> {
  try {
    const { data } = await db
      .from("conversations")
      .select("id, contact_phone, contact_display_name, meta")
      .eq("tenant_id", channel.tenant_id)
      .eq("channel_id", channel.id)
      .eq("external_contact_id", c.contactId)
      .is("lead_id", null) // a chat that already has a lead needs nothing
      .limit(5);
    for (const conv of (data ?? []) as ContactRow[]) {
      await refreshContactDetails(
        db,
        { tenant_id: channel.tenant_id, contact_phone: c.phone, contact_display_name: c.name, contact_email: c.email, contact_country: c.country } as Parameters<typeof refreshContactDetails>[1],
        conv
      );
      await ensureLeadForConversation(db, channel.tenant_id, conv.id);
    }
  } catch (err) {
    logger.warn({ channelId: channel.id, err: err instanceof Error ? err.message : String(err) }, "Chatwoot contact update not applied (non-fatal)");
  }
}
