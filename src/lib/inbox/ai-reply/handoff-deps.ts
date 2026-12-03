// The real database side of the hand-off follow-up. Every query is scoped to the tenant.

import { createServiceClient } from "@/lib/supabase/server";
import { OWNERLESS_FILTER } from "@/lib/inbox/claim-rules";
import { aiReplyServerEnabled, AI_RESUMED_META_KEY, HANDOFF_AI_RESUME_MS, HANDOFF_WAIT_META_KEY } from "./config";
import { createCallbackTask } from "./callback-task";
import { realAiReplyDeps } from "./deps";
import type { HandoffDeps } from "./handoff";

type Meta = Record<string, unknown>;

export function realHandoffDeps(): HandoffDeps {
  const base = realAiReplyDeps();
  return {
    serverEnabled: aiReplyServerEnabled(),
    loadState: base.loadState,
    stillUnowned: base.stillUnowned,
    sendAi: base.sendAi,
    createCallbackTask,

    async claimWait(tenantId, conversationId, now) {
      const db = await createServiceClient();
      const { data: conv } = await db.from("conversations").select("meta").eq("id", conversationId).eq("tenant_id", tenantId).maybeSingle();
      if (!conv) return false;
      const meta = ((conv as { meta: Meta | null }).meta ?? {}) as Meta;
      const last = Date.parse(typeof meta[HANDOFF_WAIT_META_KEY] === "string" ? (meta[HANDOFF_WAIT_META_KEY] as string) : "");
      if (Number.isFinite(last) && now - last < HANDOFF_AI_RESUME_MS) return false;   // at most one per window
      const { data: claimed } = await db
        .from("conversations")
        .update({ meta: { ...meta, [HANDOFF_WAIT_META_KEY]: new Date(now).toISOString() } })
        .eq("id", conversationId)
        .eq("tenant_id", tenantId)
        .select("id")
        .maybeSingle();
      return !!claimed;
    },

    async releaseWait(tenantId, conversationId) {
      const db = await createServiceClient();
      const { data: conv } = await db.from("conversations").select("meta").eq("id", conversationId).eq("tenant_id", tenantId).maybeSingle();
      if (!conv) return;
      const { [HANDOFF_WAIT_META_KEY]: _at, ...rest } = ((conv as { meta: Meta | null }).meta ?? {}) as Meta;
      void _at;
      await db.from("conversations").update({ meta: rest }).eq("id", conversationId).eq("tenant_id", tenantId);
    },

    async resumeAi(tenantId, conversationId, now) {
      const db = await createServiceClient();
      const { data: conv } = await db.from("conversations").select("meta").eq("id", conversationId).eq("tenant_id", tenantId).maybeSingle();
      if (!conv) return false;
      const meta = ((conv as { meta: Meta | null }).meta ?? {}) as Meta;
      // needs_human stays (the team still has to follow up). Only while nobody owns the chat and the AI is still off.
      const { data: resumed } = await db
        .from("conversations")
        .update({ ai_autonomy: "autonomous", meta: { ...meta, [AI_RESUMED_META_KEY]: new Date(now).toISOString() } })
        .eq("id", conversationId)
        .eq("tenant_id", tenantId)
        .eq("ai_autonomy", "off")
        .or(OWNERLESS_FILTER)
        .select("id")
        .maybeSingle();
      return !!resumed;
    },
  };
}
