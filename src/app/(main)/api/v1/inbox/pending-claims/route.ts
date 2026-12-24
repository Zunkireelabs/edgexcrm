// GET /api/v1/inbox/pending-claims
// Website chats waiting to be accepted RIGHT NOW (a visitor wrote recently and nobody owns the chat). Feeds the app-wide
// "New website chat" pop-up: on load, every 30 seconds, and whenever the live feed fires. Rules: src/lib/inbox/claim-rules.ts.

import { authenticateRequest } from "@/lib/api/auth";
import { canSeeNav } from "@/lib/api/permissions";
import { apiUnauthorized, apiForbidden, apiSuccess } from "@/lib/api/response";
import { createServiceClient } from "@/lib/supabase/server";
import { OWNERLESS_FILTER, POPUP_WINDOW_HOURS, isWaitingForPerson } from "@/lib/inbox/claim-rules";
import { acceptRequiredChannelIds } from "@/lib/inbox/claim";
import { maskChatCards } from "@/lib/inbox/contact-privacy";
import { readNeedsHuman } from "@/lib/inbox/ai-reply/config";
import { logger } from "@/lib/logger";

const MAX_CARDS = 20;
// Read more than we show: chats the AI is handling are filtered in code below, after the database filters.
const FETCH_ROWS = 60;

interface PendingRow {
  id: string;
  contact_display_name: string | null;
  contact_phone: string | null;
  last_message_preview: string | null;
  last_message_at: string | null;
  last_message_direction: string | null;
  ai_autonomy: string | null;
  meta: unknown;
  lead_id: string | null;
  whatsapp?: true;
}

export async function GET() {
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  // Everyone who can open the Inbox sees waiting chats (that is what lets the first free person take one).
  if (!canSeeNav(auth.permissions, "/inbox")) return apiForbidden();

  const supabase = await createServiceClient();
  const since = new Date(Date.now() - POPUP_WINDOW_HOURS * 3_600_000).toISOString();

  const { data, error } = await supabase
    .from("conversations")
    .select("id, contact_display_name, contact_phone, last_message_preview, last_message_at, last_message_direction, ai_autonomy, meta, lead_id")
    .eq("tenant_id", auth.tenantId)
    .eq("status", "open")
    .in("provider", ["chatwoot"])
    .or(OWNERLESS_FILTER)
    .gte("last_message_at", since)
    .order("last_message_at", { ascending: false })
    .limit(FETCH_ROWS);

  if (error) return apiSuccess([]);

  // WhatsApp joins the pop-up ONLY while a student is waiting for a person (switch on, nobody owns it, needs_human set).
  let whatsapp: PendingRow[] = [];
  try {
    const channelIds = await acceptRequiredChannelIds(supabase, auth.tenantId);
    if (channelIds.length > 0) {
      const res = await supabase
        .from("conversations")
        .select("id, contact_display_name, contact_phone, last_message_preview, last_message_at, last_message_direction, ai_autonomy, meta, lead_id, provider, status, assignee_type, assigned_to_user_id")
        .eq("tenant_id", auth.tenantId)
        .eq("status", "open")
        .eq("provider", "whatsapp")
        .in("channel_id", channelIds)
        .or(OWNERLESS_FILTER)
        .gte("last_message_at", since)
        .order("last_message_at", { ascending: false })
        .limit(FETCH_ROWS);
      if (res.error) throw new Error(res.error.message);
      whatsapp = ((res.data ?? []) as (PendingRow & { provider: string; status: string; assignee_type: string | null; assigned_to_user_id: string | null })[])
        .filter((r) => isWaitingForPerson(r, true))
        .map((r) => ({ ...r, whatsapp: true }));
    }
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, "pending-claims: WhatsApp chats could not be read");
  }

  // Still waiting for a PERSON when the visitor spoke last, or when the AI is the one answering (its replies make the last
  // message "outbound", but nobody human has taken the chat) or has handed it over. A chat a teammate answered has an owner
  // and is already filtered out above.
  const rows = [...((data ?? []) as PendingRow[]), ...whatsapp];
  const cards = rows
    .filter((r) => r.last_message_direction === "inbound" || r.ai_autonomy === "autonomous" || readNeedsHuman(r.meta) !== null)
    .map((r) => ({
      id: r.id,
      contact_display_name: r.contact_display_name,
      contact_phone: r.contact_phone,
      last_message_preview: r.last_message_preview,
      last_message_at: r.last_message_at,
      last_message_direction: r.last_message_direction,
      ai_replying: r.ai_autonomy === "autonomous",
      needs_human: readNeedsHuman(r.meta) !== null,
      ...(r.whatsapp && { channel: "WhatsApp" }),
    }))
    // Chats that need a person first, then newest.
    .sort((a, b) => Number(b.needs_human) - Number(a.needs_human))
    .slice(0, MAX_CARDS);

  // EDGEX-307: cards don't carry lead_id, so put it back for the check and leave it out of the reply.
  const leadOf = new Map(rows.map((r) => [r.id, r.lead_id]));
  const checked = cards.map((card) => ({ ...card, lead_id: leadOf.get(card.id) ?? null }));
  await maskChatCards(supabase, auth, checked);
  const safe = checked.map(({ lead_id: _lead, ...card }) => card);

  // When the visitor last wrote: brings a dismissed card back even if the AI has replied since.
  const lastWrote = new Map<string, string | null>();
  if (cards.length > 0) {
    const signals = await supabase
      .from("inbox_chat_signals")
      .select("conversation_id, last_customer_message_at")
      .eq("tenant_id", auth.tenantId)
      .in("conversation_id", cards.map((c) => c.id));
    if (signals.error) logger.warn({ err: signals.error.message }, "pending-claims: chat signals could not be read");
    for (const s of (signals.data ?? []) as { conversation_id: string; last_customer_message_at: string | null }[]) {
      lastWrote.set(s.conversation_id, s.last_customer_message_at);
    }
  }
  return apiSuccess(safe.map((c) => ({ ...c, last_customer_message_at: lastWrote.get(c.id) ?? null })));
}
