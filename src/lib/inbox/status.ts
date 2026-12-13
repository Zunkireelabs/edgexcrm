// Applies one provider delivery status (delivered / read / failed) to our outbound message row.
// Used by the Meta webhook and by the catch-up job (processPendingStatuses) for statuses that
// arrived before the row had its provider_message_id.

import type { SupabaseClient } from "@supabase/supabase-js";
import type { StatusEventResult } from "./adapters/types";
import { formatStoredError, messageForCode } from "./meta-errors";

const RANK: Record<string, number> = { queued: 0, sent: 1, delivered: 2, read: 3 };

export type StatusApplyOutcome = "applied" | "skipped" | "not_found";

export async function applyStatusUpdate(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabase: SupabaseClient<any>,
  channelId: string,
  s: StatusEventResult
): Promise<StatusApplyOutcome> {
  const { data } = await supabase
    .from("messages")
    .select("id, status")
    .eq("provider_message_id", s.providerMessageId)
    .eq("channel_id", channelId)
    .maybeSingle();
  if (!data) return "not_found";

  const row = data as { id: string; status: string };
  const current = RANK[row.status] ?? 0;
  const patch: Record<string, unknown> = {};

  if (s.status === "failed") {
    // A failure can't undo a read; an already-failed row stays as it is.
    if (row.status === "failed" || current >= RANK.read) return "skipped";
    patch.status = "failed";
    const code = s.errorCode ?? null;
    patch.error = formatStoredError(code, messageForCode(code, s.errorMessage) ?? "WhatsApp couldn't deliver this message.");
  } else {
    // Forward-only, as before: never downgrade (read → delivered). A delivered/read after a failed wins (it did arrive).
    if (current >= RANK[s.status]) return "skipped";
    patch.status = s.status;
    if (s.status === "delivered" && s.timestamp) patch.delivered_at = s.timestamp;
    if (s.status === "read" && s.timestamp) patch.read_at = s.timestamp;
  }

  await supabase.from("messages").update(patch).eq("id", row.id);
  return "applied";
}
