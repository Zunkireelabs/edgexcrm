// The real database side of the file acknowledgement. Every query is scoped to the tenant.

import { createServiceClient } from "@/lib/supabase/server";
import { logger } from "@/lib/logger";
import { NotificationTypes, upsertThreadNotification } from "@/lib/notifications";
import { resolveInboundRecipients } from "@/lib/inbox/inbound-recipients";
import { ATTACHMENT_ACK_META_KEY, ATTACHMENT_ACK_MIN_GAP_MS } from "./config";
import { realAiReplyDeps } from "./deps";
import type { AttachmentDeps } from "./attachment";

type Meta = Record<string, unknown>;

export function realAttachmentDeps(): AttachmentDeps {
  const base = realAiReplyDeps();
  return {
    loadState: base.loadState,
    stillUnowned: base.stillUnowned,
    sendAi: base.sendAi,

    async claimAck(tenantId, conversationId, now) {
      const db = await createServiceClient();
      const { data: conv } = await db.from("conversations").select("meta").eq("id", conversationId).eq("tenant_id", tenantId).maybeSingle();
      if (!conv) return false;
      const meta = ((conv as { meta: Meta | null }).meta ?? {}) as Meta;
      const last = Date.parse(typeof meta[ATTACHMENT_ACK_META_KEY] === "string" ? (meta[ATTACHMENT_ACK_META_KEY] as string) : "");
      if (Number.isFinite(last) && now - last < ATTACHMENT_ACK_MIN_GAP_MS) return false;
      // One process, one run per chat at a time (attachment.ts), so this read-then-write cannot race with another run of itself.
      const { data: claimed } = await db
        .from("conversations")
        .update({ meta: { ...meta, [ATTACHMENT_ACK_META_KEY]: new Date(now).toISOString() } })
        .eq("id", conversationId)
        .eq("tenant_id", tenantId)
        .select("id")
        .maybeSingle();
      return !!claimed;
    },

    async releaseAck(tenantId, conversationId) {
      const db = await createServiceClient();
      const { data: conv } = await db.from("conversations").select("meta").eq("id", conversationId).eq("tenant_id", tenantId).maybeSingle();
      if (!conv) return;
      const { [ATTACHMENT_ACK_META_KEY]: _at, ...rest } = ((conv as { meta: Meta | null }).meta ?? {}) as Meta;
      void _at;
      await db.from("conversations").update({ meta: rest }).eq("id", conversationId).eq("tenant_id", tenantId);
    },

    async notifyTeam(tenantId, conversationId) {
      try {
        const db = await createServiceClient();
        const { data: conv } = await db
          .from("conversations")
          .select("provider, assignee_type, assigned_to_user_id, lead_id, contact_display_name, contact_phone")
          .eq("id", conversationId)
          .eq("tenant_id", tenantId)
          .maybeSingle();
        if (!conv) return;
        const c = conv as { provider: string; assignee_type: string; assigned_to_user_id: string | null; lead_id: string | null; contact_display_name: string | null; contact_phone: string | null };
        const { userIds } = await resolveInboundRecipients(db, { tenantId, provider: c.provider, assigneeType: c.assignee_type, assignedToUserId: c.assigned_to_user_id, leadId: c.lead_id });
        const who = c.contact_display_name || c.contact_phone || "A visitor";
        await Promise.all(
          userIds.map((userId) =>
            upsertThreadNotification({
              tenantId,
              userId,
              type: NotificationTypes.INBOX_MESSAGE_RECEIVED,
              title: "Needs a human",
              message: `${who} sent a file`,
              link: `/inbox?conversation=${conversationId}`,
            })
          )
        );
      } catch (err) {
        logger.warn({ conversationId, err: err instanceof Error ? err.message : String(err) }, "File acknowledgement: could not notify the team (non-fatal)");
      }
    },
  };
}
