// EDGEX-267: an outbound message is saved as "queued" BEFORE the provider is called. If the server dies (a deploy swaps the
// container, out of memory, the request is killed) it would stay "queued" forever. This sweeper, run from the existing
// 15-minute ops-inbox-process job, marks such rows failed with an honest "may or may not have been sent" text.
//
// It never resends and the text has no "[code]" prefix, so isRetryableStoredError() is false and the thread shows no Retry.
// A late "sent" write or a Meta delivered/read status can still correct the row afterwards (status.ts: delivered/read after a
// failed wins), as long as a provider id was stored; a crash before ANY provider id exists cannot be matched by a webhook.
//
// Deliberately cross-tenant (a system job, like processPendingStatuses): it reads no content and writes only status + error
// on rows matching its own predicate. Logs carry ids only.

import { createServiceClient } from "@/lib/supabase/server";
import { logger } from "@/lib/logger";

/** A real send is queued for well under 2 minutes (token + upload + one provider call). 10 minutes never hits a live one. */
export const STUCK_QUEUED_AFTER_MS = 10 * 60 * 1000;
export const STUCK_QUEUED_BATCH = 200;

export const STUCK_QUEUED_ERROR =
  "We couldn't confirm this message was sent. The server stopped before the reply came back. It may or may not have reached the student. Check the chat before sending again.";

export async function failStuckQueuedMessages(now: Date = new Date()): Promise<{ swept: number }> {
  const supabase = await createServiceClient();
  const cutoff = new Date(now.getTime() - STUCK_QUEUED_AFTER_MS).toISOString();

  // COALESCE(queued_at, created_at): rows saved before the column existed have no queued_at, so they fall back to created_at.
  const withStamp = await supabase
    .from("messages")
    .select("id")
    .eq("direction", "outbound")
    .eq("status", "queued")
    .lt("queued_at", cutoff)
    .limit(STUCK_QUEUED_BATCH);
  if (withStamp.error) throw new Error(`stuck-queued: could not read rows: ${withStamp.error.message}`);

  const ids = ((withStamp.data ?? []) as { id: string }[]).map((r) => r.id);

  if (ids.length < STUCK_QUEUED_BATCH) {
    const noStamp = await supabase
      .from("messages")
      .select("id")
      .eq("direction", "outbound")
      .eq("status", "queued")
      .is("queued_at", null)
      .lt("created_at", cutoff)
      .limit(STUCK_QUEUED_BATCH - ids.length);
    if (noStamp.error) throw new Error(`stuck-queued: could not read rows: ${noStamp.error.message}`);
    ids.push(...((noStamp.data ?? []) as { id: string }[]).map((r) => r.id));
  }

  if (ids.length === 0) return { swept: 0 };

  // status='queued' again here: a send that finished in between (sent/delivered) is never overwritten.
  const { data, error } = await supabase
    .from("messages")
    .update({ status: "failed", error: STUCK_QUEUED_ERROR })
    .in("id", ids)
    .eq("direction", "outbound")
    .eq("status", "queued")
    .select("id, tenant_id, conversation_id");
  if (error) throw new Error(`stuck-queued: could not mark rows failed: ${error.message}`);

  const rows = (data ?? []) as { id: string; tenant_id: string; conversation_id: string }[];
  for (const r of rows) {
    logger.warn({ messageId: r.id, tenantId: r.tenant_id, conversationId: r.conversation_id }, "inbox: a message stuck on queued was marked failed (uncertain)");
  }
  return { swept: rows.length };
}
