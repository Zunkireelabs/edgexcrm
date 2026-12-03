// The real database side of the "never silent" message. Every query is scoped to the tenant.

import { createServiceClient } from "@/lib/supabase/server";
import { logger } from "@/lib/logger";
import { NotificationTypes, upsertThreadNotification } from "@/lib/notifications";
import { resolveInboundRecipients } from "@/lib/inbox/inbound-recipients";
import { OWNERLESS_FILTER } from "@/lib/inbox/claim-rules";
import { AI_FAILED_META_KEY } from "./config";
import { realAiReplyDeps } from "./deps";
import type { FailureDeps } from "./failure";

export function realFailureDeps(): FailureDeps {
  const base = realAiReplyDeps();
  return {
    loadState: base.loadState,
    stillUnowned: base.stillUnowned,
    sendAi: base.sendAi,

    async markAiFailed({ tenantId, conversationId, reason }) {
      const db = await createServiceClient();
      const { data: conv } = await db
        .from("conversations")
        .select("meta, provider, assignee_type, assigned_to_user_id, lead_id, contact_display_name, contact_phone")
        .eq("id", conversationId)
        .eq("tenant_id", tenantId)
        .maybeSingle();
      if (!conv) return;
      const c = conv as { meta: Record<string, unknown> | null; provider: string; assignee_type: string; assigned_to_user_id: string | null; lead_id: string | null; contact_display_name: string | null; contact_phone: string | null };

      // Only while nobody owns the chat, and NEVER touching ai_autonomy: the AI stays on for the visitor's next message.
      const { data: flagged } = await db
        .from("conversations")
        .update({ meta: { ...(c.meta ?? {}), [AI_FAILED_META_KEY]: { at: new Date().toISOString(), reason } } })
        .eq("id", conversationId)
        .eq("tenant_id", tenantId)
        .or(OWNERLESS_FILTER)
        .select("id")
        .maybeSingle();
      if (!flagged) return;

      try {
        const { userIds } = await resolveInboundRecipients(db, {
          tenantId,
          provider: c.provider,
          assigneeType: c.assignee_type,
          assignedToUserId: c.assigned_to_user_id,
          leadId: c.lead_id,
        });
        const who = c.contact_display_name || c.contact_phone || "a visitor";
        await Promise.all(
          userIds.map((userId) =>
            upsertThreadNotification({
              tenantId,
              userId,
              type: NotificationTypes.INBOX_MESSAGE_RECEIVED,
              title: "Needs a human",
              message: `The AI could not answer ${who} in time`,
              link: `/inbox?conversation=${conversationId}`,
            })
          )
        );
      } catch (err) {
        logger.warn({ conversationId, err: err instanceof Error ? err.message : String(err) }, "AI failure: could not notify the team (non-fatal)");
      }
    },
  };
}
