// Async inbound processor — drained by src/app/api/internal/inbox/process/route.ts.
// Processes events of type 'inbox.inbound_received' from the events queue:
//   1. Idempotent message insert (partial-unique ON CONFLICT DO NOTHING)
//   2. find-or-create conversation (channel_id, external_contact_id)
//   3. Decision D: phone auto-link via normalizePhone, then (web chat) email auto-link via
//      normalizeEmail — single match only, tenant-scoped, never creates a lead
//   4. Bump unread_count + last_message_*

import { freeStuckChat } from "@/lib/inbox/claim";
import { createServiceClient } from "@/lib/supabase/server";
import { messagePreview } from "./message-preview";
import { logger } from "@/lib/logger";
import { normalizeEmail, normalizePhone } from "@/lib/leads/dedup";
import { parseStoredPhone } from "@/lib/phone-utils";
import { NotificationTypes, upsertThreadNotification } from "@/lib/notifications";
import { resolveInboundRecipients } from "@/lib/inbox/inbound-recipients";
import { QUICK_INBOUND_ATTEMPTS, aiReplyServerEnabled, readAiReplyConfig } from "@/lib/inbox/ai-reply/config";
import { dispatchVisitorTurn } from "@/lib/inbox/ai-reply/dispatch";
import { lagMs, parseProviderTimestamp } from "@/lib/inbox/ai-reply/timing";
import { refreshCallbackTasks, updateCallbackTaskContact } from "@/lib/inbox/ai-reply/callback-task";
import { isAnonymousVisitorHandle } from "./lead-from-conversation";
import { ensureWebsiteChatLead, type AutoLeadConversation } from "./website-chat/auto-lead";
import { websiteChatLeadDeps } from "./website-chat/auto-lead-db";
import { decryptToken } from "./crypto";
import { resolveAndStoreAttachments } from "./media";
import type { InboundMediaDescriptor, InteractiveReply, StatusEventResult } from "./adapters/types";
import { applyStatusUpdate } from "./status";
import { requestPersonIfAsked } from "./whatsapp-person-request";
import { initialWhatsappAi, reopenForAi, resumeAiAfterStart, scheduleWhatsappAiReply } from "./whatsapp-ai";
import { writeSystemNote } from "./claim";
import { createAuditLog } from "@/lib/api/audit";
import { sendMessage } from "./send-message";
import {
  START_CONFIRMATION,
  START_NOTE,
  STOP_CONFIRMATION,
  STOP_NOTE,
  honorsOptOut,
  parseOptOutCommand,
  saveOptOutCommand,
  type OptOutCommand,
} from "./opt-out";

/**
 * messages.inbound_processing_at (migration 305) says a message is still being worked on; NULL = finished (and every row from
 * before the migration). A run that is this old has died, so another run may finish the job.
 */
const PROCESSING_LEASE_MS = 2 * 60_000;
/** "Died already": lets the next attempt take over at once, after an error we caught. */
const LEASE_RELEASED = new Date(0).toISOString();

/** Meta already has its "received", so nobody else would ever bring a message back: keep trying for a day (see QUICK_INBOUND_ATTEMPTS). */
const GIVE_UP_AFTER_MS = 24 * 60 * 60_000;

/** The event itself is broken: trying again can never help. */
class InvalidEventError extends Error {}

// A BSUID is letters/digits/dots ("NP.1763…"); anything else is never put into a PostgREST filter string.
const BSUID_SAFE = /^[A-Za-z0-9._-]+$/;

interface InboundEventPayload {
  channel_id: string;
  tenant_id: string;
  provider: string;
  external_contact_id: string;
  contact_phone: string | null;
  /** Present for web chat (Chatwoot); absent on events queued before this field existed. */
  contact_email?: string | null;
  /** Website chat: the country the visitor typed (EDGEX-280); absent on older events. */
  contact_country?: string | null;
  contact_display_name: string | null;
  /** WhatsApp BSUID when Meta sent one (EDGEX-276); absent on older events and other providers. */
  contact_bsuid?: string | null;
  provider_message_id: string;
  provider_timestamp: string | null;
  /** ms epoch when the Chatwoot webhook reached this server (timing logs only; absent on older events). */
  received_at?: number | null;
  content_text: string | null;
  attachments: InboundMediaDescriptor[];
  /** The button or list choice; absent on older events and other providers. */
  interactive_reply?: InteractiveReply | null;
}

interface EventRow {
  id: string;
  tenant_id: string;
  created_at?: string | null;
  payload: InboundEventPayload;
}

interface ProcessResult {
  processed: number;
  skipped: number;
  errors: number;
}

export async function processInboundEvents(limit = 50): Promise<ProcessResult> {
  const supabase = await createServiceClient();

  // Fetch pending inbox.inbound_received events
  const { data: events, error: fetchErr } = await supabase
    .from("events")
    .select("id, tenant_id, payload, created_at")
    .eq("type", "inbox.inbound_received")
    .eq("status", "pending")
    .order("created_at", { ascending: true })
    .limit(limit);

  if (fetchErr) {
    logger.error({ err: fetchErr }, "processInboundEvents: failed to fetch events");
    return { processed: 0, skipped: 0, errors: 1 };
  }

  return runEventLoop(supabase, (events ?? []) as EventRow[]);
}

// By-id entry point for the webhook's post-response after() hook (S2-B): process only
// the event(s) that specific webhook call just inserted, never "drain N". Still filters
// on status='pending' so a row the */15 cron (or another after() call, in a retry) has
// already completed/failed isn't reset — and the message insert's ON CONFLICT DO NOTHING
// (channel_id, provider_message_id) makes a genuine race between this and the cron
// harmless either way: whichever runs second finds the row already handled.
export async function processInboundEventsByIds(ids: string[]): Promise<ProcessResult> {
  if (ids.length === 0) return { processed: 0, skipped: 0, errors: 0 };

  const supabase = await createServiceClient();

  const { data: events, error: fetchErr } = await supabase
    .from("events")
    .select("id, tenant_id, payload, created_at")
    .eq("type", "inbox.inbound_received")
    .eq("status", "pending")
    .in("id", ids);

  if (fetchErr) {
    logger.error({ err: fetchErr }, "processInboundEventsByIds: failed to fetch events");
    return { processed: 0, skipped: 0, errors: 1 };
  }

  return runEventLoop(supabase, (events ?? []) as EventRow[]);
}

// Statuses (delivered/read/failed) that reached the webhook before our row had its provider_message_id
// are parked as inbox.status_pending events. Applied here once the row exists; given up after 3 tries.
export async function processPendingStatuses(limit = 100): Promise<{ applied: number; waiting: number; failed: number; errors: number }> {
  const supabase = await createServiceClient();
  const { data: events, error: fetchErr } = await supabase
    .from("events")
    .select("id, entity_id, payload, attempts")
    .eq("type", "inbox.status_pending")
    .eq("status", "pending")
    .order("created_at", { ascending: true })
    .limit(limit);

  if (fetchErr) {
    logger.error({ err: fetchErr }, "processPendingStatuses: failed to fetch events");
    return { applied: 0, waiting: 0, failed: 0, errors: 1 };
  }

  let applied = 0;
  let waiting = 0;
  let failed = 0;
  let errors = 0;
  for (const evt of (events ?? []) as { id: string; entity_id: string; payload: StatusEventResult; attempts: number | null }[]) {
    try {
      const outcome = await applyStatusUpdate(supabase, evt.entity_id, evt.payload);
      if (outcome !== "not_found") {
        await supabase.from("events").update({ status: "completed" }).eq("id", evt.id);
        applied++;
        continue;
      }
      const attempts = (evt.attempts ?? 0) + 1;
      await supabase
        .from("events")
        .update({ attempts, last_error: "message not found yet", status: attempts >= 3 ? "failed" : "pending" })
        .eq("id", evt.id);
      if (attempts >= 3) failed++;
      else waiting++;
    } catch (err) {
      errors++;
      logger.error({ err, eventId: evt.id }, "processPendingStatuses: failed to apply status");
    }
  }
  return { applied, waiting, failed, errors };
}

async function runEventLoop(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  events: EventRow[]
): Promise<ProcessResult> {
  let processed = 0;
  let skipped = 0;
  let errors = 0;

  if (events.length === 0) {
    return { processed: 0, skipped: 0, errors: 0 };
  }

  for (const evt of events) {
    const own: OwnedMessage = {};
    try {
      if ((await processOneEvent(supabase, evt, own)) === "in_flight") {
        // Another run is on this message right now. Leave the event pending: a later pass closes it, or takes over if that run died.
        skipped++;
        continue;
      }
      await supabase
        .from("events")
        .update({ status: "completed" })
        .eq("id", evt.id);
      processed++;
    } catch (err) {
      errors++;
      const errMsg = err instanceof Error ? err.message : String(err);
      logger.error({ err, eventId: evt.id }, "processInboundEvents: failed to process event");
      if (own.messageId) {
        // The message is saved but not finished. Let the next attempt pick it up at once instead of waiting out the lease.
        await supabase.from("messages").update({ inbound_processing_at: LEASE_RELEASED }).eq("id", own.messageId).eq("tenant_id", evt.payload.tenant_id);
      }
      // Increment attempt counter; leave as pending for retry up to MAX attempts (mig 002 attempts column)
      const { data: current } = await supabase
        .from("events")
        .select("attempts")
        .eq("id", evt.id)
        .single();
      const attempts = ((current as { attempts?: number } | null)?.attempts ?? 0) + 1;
      const age = Date.now() - Date.parse(evt.created_at ?? "");
      const giveUp = attempts >= QUICK_INBOUND_ATTEMPTS && (err instanceof InvalidEventError || !(age < GIVE_UP_AFTER_MS));
      await supabase
        .from("events")
        .update({
          last_error: errMsg,
          attempts,
          status: giveUp ? "failed" : "pending",
        })
        .eq("id", evt.id);
      if (giveUp) logger.error({ eventId: evt.id, attempts }, "processInboundEvents: giving up on an inbound event");
    }
  }

  return { processed, skipped, errors };
}

/** Filled in as soon as this run is the one responsible for a message, so a failure releases only its own work. */
interface OwnedMessage {
  messageId?: string;
}

/**
 * After a duplicate: is there unfinished work to take over? "finished" = nothing to do, "in_flight" = another run is (or may be)
 * on it. Taking over is one conditional update, so two runs can't both get it.
 */
async function resumeInbound(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  p: InboundEventPayload
): Promise<{ id: string; conversation_id: string; attachments: unknown } | "finished" | "in_flight"> {
  const { data, error } = await supabase
    .from("messages")
    .select("id, conversation_id, attachments, inbound_processing_at")
    .eq("channel_id", p.channel_id)
    .eq("provider_message_id", p.provider_message_id)
    .eq("tenant_id", p.tenant_id)
    .maybeSingle();
  if (error) throw new Error(`Failed to read a duplicate message: ${error.message}`);
  const row = data as { id: string; conversation_id: string; attachments: unknown; inbound_processing_at: string | null } | null;
  if (!row?.inbound_processing_at) return "finished";

  const { data: taken, error: takeErr } = await supabase
    .from("messages")
    .update({ inbound_processing_at: new Date().toISOString() })
    .eq("id", row.id)
    .eq("tenant_id", p.tenant_id)
    .lt("inbound_processing_at", new Date(Date.now() - PROCESSING_LEASE_MS).toISOString())
    .select("id")
    .maybeSingle();
  if (takeErr) throw new Error(`Failed to resume a message: ${takeErr.message}`);
  return taken ? row : "in_flight";
}

async function processOneEvent(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  evt: EventRow,
  own: OwnedMessage
): Promise<"done" | "in_flight"> {
  const p = evt.payload;
  const missing = (["channel_id", "tenant_id", "external_contact_id", "provider_message_id"] as const).filter((k) => !p[k]);
  if (missing.length > 0) {
    // Key names only, never values.
    throw new InvalidEventError(`Invalid inbox.inbound_received payload: missing required fields: ${missing.join(", ")}`);
  }

  const t0 = Date.now();
  const marks: Record<string, number> = {};
  const mark = (name: string) => {
    marks[name] = Date.now() - t0;
  };

  // 1. find-or-create conversation
  const CONV_COLS = "id, lead_id, unread_count, assigned_to_user_id, assignee_type, ai_autonomy, contact_phone, contact_display_name, meta, external_contact_id, status";
  let { data: existingConv } = await supabase
    .from("conversations")
    .select(CONV_COLS)
    .eq("channel_id", p.channel_id)
    .eq("external_contact_id", p.external_contact_id)
    .maybeSingle();

  // EDGEX-276: the same WhatsApp person can arrive once with a phone and once with only a BSUID. Find their
  // chat by BSUID (keyed by it, or remembered in meta.wa_bsuid) so they never get a second one.
  const bsuid = p.contact_bsuid && BSUID_SAFE.test(p.contact_bsuid) ? p.contact_bsuid : null;
  let convMeta: Record<string, unknown> = {};
  if (!existingConv && bsuid) {
    const { data: byBsuid } = await supabase
      .from("conversations")
      .select(CONV_COLS)
      .eq("tenant_id", p.tenant_id)
      .eq("channel_id", p.channel_id)
      .or(`external_contact_id.eq.${bsuid},meta->>wa_bsuid.eq.${bsuid}`)
      .order("last_message_at", { ascending: false, nullsFirst: false })
      .limit(1)
      .maybeSingle();
    existingConv = byBsuid;
    const found = byBsuid as typeof byBsuid & { id: string; external_contact_id: string; meta: Record<string, unknown> | null } | null;
    if (found && found.external_contact_id === bsuid && p.contact_phone && p.external_contact_id !== bsuid) {
      // Chat was opened under the BSUID; now we know the phone, so key it by the phone like every other chat.
      const upgradedMeta = { ...(found.meta ?? {}), wa_bsuid: bsuid };
      const { error: upErr } = await supabase
        .from("conversations")
        .update({ external_contact_id: p.external_contact_id, contact_phone: p.contact_phone, meta: upgradedMeta })
        .eq("id", found.id)
        .eq("tenant_id", p.tenant_id);
      if (upErr) logger.warn({ conversationId: found.id, code: upErr.code }, "inbox: could not upgrade BSUID chat to its phone number");
      else existingConv = { ...found, meta: upgradedMeta, external_contact_id: p.external_contact_id };
    }
  }

  let conversationId: string;
  let currentUnread = 0;
  let convLeadId: string | null = null;
  let convAssigneeType = "unassigned";
  let convAssignedToUserId: string | null = null;
  let convAiAutonomy = "off";
  let convStatus = "open";

  // EDGEX-307: set when an existing chat's contact details or lead change, so its call-back tasks are brought up to date.
  let contactsChanged = false;
  let leadBefore: string | null = null;

  if (existingConv) {
    const c = existingConv as { id: string; lead_id: string | null; unread_count: number; assigned_to_user_id: string | null; assignee_type: string; ai_autonomy: string };
    convAiAutonomy = c.ai_autonomy;
    convStatus = (existingConv as { status?: string }).status ?? "open";
    convMeta = ((existingConv as { meta?: Record<string, unknown> | null }).meta ?? {}) as Record<string, unknown>;
    conversationId = c.id;
    currentUnread = c.unread_count;
    convLeadId = c.lead_id;
    convAssigneeType = c.assignee_type;
    convAssignedToUserId = c.assigned_to_user_id;

    // Website chat: the visitor may share a name, email or WhatsApp number AFTER the first message (the widget asks in the chat). The
    // conversation was created without them, so pick them up from the newest message's sender; never overwrite what is already there.
    contactsChanged = await refreshContactDetails(supabase, p, existingConv as unknown as ContactRow);
    leadBefore = c.lead_id;

    // Decision D retry: the conversation existed (created before any lead matched, or
    // before this phone's lead was ever created) but still has no lead_id. Try again on
    // every subsequent inbound message — cheap (one indexed-ish LIKE/regex query) and the
    // only way an Admizz lead created AFTER the conversation ever gets linked. Never
    // overwrite an existing lead_id: `.is("lead_id", null)` on the UPDATE makes a race
    // against a concurrent manual link or another inbound event harmless (whichever write
    // lands second finds 0 rows and no-ops) rather than silently clobbering a human's choice.
    if (!convLeadId) {
      const retryLeadId = await resolveLeadForContact(supabase, p.tenant_id, p.contact_phone, p.contact_email ?? null);
      if (retryLeadId) {
        const { data: linked } = await supabase
          .from("conversations")
          .update({ lead_id: retryLeadId })
          .eq("id", conversationId)
          .eq("tenant_id", p.tenant_id)
          .is("lead_id", null)
          .select("id")
          .maybeSingle();
        if (linked) convLeadId = retryLeadId;
      }
    }
  } else {
    // Create new conversation; attempt phone-based lead linkage (Decision D)
    const resolvedLeadId = await resolveLeadForContact(supabase, p.tenant_id, p.contact_phone, p.contact_email ?? null);
    const newAiAutonomy = await initialAiAutonomy(supabase, p, resolvedLeadId, bsuid);

    const { data: newConv, error: createErr } = await supabase
      .from("conversations")
      .insert({
        tenant_id: p.tenant_id,
        channel_id: p.channel_id,
        provider: p.provider,
        external_contact_id: p.external_contact_id,
        contact_phone: p.contact_phone ?? null,
        contact_display_name: p.contact_display_name ?? null,
        // Web chat visitors often give an email, not a phone: keep it on the conversation.
        ...(p.contact_email || p.contact_country || bsuid ? { meta: { ...(p.contact_email ? { contact_email: p.contact_email } : {}), ...(p.contact_country ? { contact_country: p.contact_country } : {}), ...(bsuid ? { wa_bsuid: bsuid } : {}) } } : {}),
        lead_id: resolvedLeadId,
        unread_count: 0,
        last_message_at: p.provider_timestamp ?? new Date().toISOString(),
        last_message_preview: messagePreview(p.content_text, p.attachments),
        last_message_direction: "inbound",
        ai_autonomy: newAiAutonomy,
      })
      .select("id")
      .single();

    if (createErr || !newConv) {
      // May be a race — try to fetch again
      const { data: raceConv } = await supabase
        .from("conversations")
        .select("id, lead_id, unread_count, assigned_to_user_id, assignee_type, ai_autonomy, status, meta")
        .eq("channel_id", p.channel_id)
        .eq("external_contact_id", p.external_contact_id)
        .maybeSingle();

      if (!raceConv) {
        throw new Error(`Failed to create conversation: ${createErr?.message}`);
      }
      const r = raceConv as { id: string; lead_id: string | null; unread_count: number; assigned_to_user_id: string | null; assignee_type: string; ai_autonomy: string };
      convAiAutonomy = r.ai_autonomy;
      convStatus = (raceConv as { status?: string }).status ?? "open";
      convMeta = (raceConv as { meta?: Record<string, unknown> | null }).meta ?? {};
      conversationId = r.id;
      currentUnread = r.unread_count;
      convLeadId = r.lead_id;
      convAssigneeType = r.assignee_type;
      convAssignedToUserId = r.assigned_to_user_id;
    } else {
      conversationId = (newConv as { id: string }).id;
      currentUnread = 0;
      convLeadId = resolvedLeadId;
      convAiAutonomy = newAiAutonomy;
      // New conversations always start unassigned
    }
  }

  // EDGEX-280: a website chat with name + country + phone/email gets a lead (or links to the one that matches). Never blocks the message.
  if (p.provider === "chatwoot" && !convLeadId) {
    const leadId = await ensureLeadForConversation(supabase, p.tenant_id, conversationId);
    if (leadId) convLeadId = leadId;
  }

  if (existingConv && (contactsChanged || convLeadId !== leadBefore)) await refreshCallbackTasks(p.tenant_id, conversationId, supabase);

  mark("conversation");

  // 2. Idempotent message insert — ON CONFLICT DO NOTHING (partial unique on channel_id + provider_message_id)
  // Persist the message FIRST with attachments empty; media is resolved AFTER and
  // patched in below. A failed media fetch must never cost the message its text
  // (docs/INBOX-ATTACHMENTS-BRIEF.md §5) — this ordering is what guarantees that even
  // if the resolve step throws, the message row insert above it has already landed.
  const { data: insertedMsg, error: msgErr } = await supabase
    .from("messages")
    .insert({
      tenant_id: p.tenant_id,
      conversation_id: conversationId,
      channel_id: p.channel_id,
      provider_message_id: p.provider_message_id,
      direction: "inbound",
      author_type: "customer",
      content_text: p.content_text ?? null,
      attachments: [],
      status: "received",
      provider_timestamp: p.provider_timestamp ?? null,
      inbound_processing_at: new Date().toISOString(),
      ...(p.interactive_reply && { interactive_reply: p.interactive_reply }),
    })
    .select("id")
    .single();

  // UNIQUE conflict = this message is already saved: finished, being processed, or left half done by a run that died.
  if (msgErr && msgErr.code !== "23505") {
    throw new Error(`Failed to insert message: ${msgErr.message}`);
  }

  const isDuplicate = msgErr?.code === "23505";
  let resumed = false;
  let attachmentsStored = false;
  let messageId: string;
  if (isDuplicate) {
    const left = await resumeInbound(supabase, p);
    if (left === "finished") return "done";
    if (left === "in_flight") return "in_flight";
    resumed = true;
    messageId = left.id;
    conversationId = left.conversation_id;
    attachmentsStored = Array.isArray(left.attachments) && left.attachments.length > 0;
    logger.warn({ messageId, conversationId }, "inbox: finishing a message an earlier run left half done");
  } else {
    messageId = (insertedMsg as { id: string }).id;
  }
  own.messageId = messageId;
  mark("message_inserted");

  // EDGEX-306: the handler can't use the Inbox any more: free the chat BEFORE anything below reacts to this message.
  if (convAssigneeType === "human" && convAssignedToUserId) {
    const freed = await freeStuckChat(supabase, { tenantId: p.tenant_id, conversationId, channelId: p.channel_id, provider: p.provider, handlerId: convAssignedToUserId });
    if (freed) {
      convAssigneeType = "unassigned";
      convAssignedToUserId = null;
      convStatus = "open";
    }
  }

  // 2a. STOP / START (WhatsApp). Saved before anything else can react to this message. If it can't be saved this throws, and the
  // event is retried: a STOP is never dropped. A caption is not a command.
  let optOut: OptOutCommand | null = null;
  let optOutChanged = false;
  if (honorsOptOut(p.provider) && p.attachments.length === 0) {
    optOut = parseOptOutCommand(p.content_text, p.interactive_reply?.title, p.interactive_reply?.id);
    if (optOut) {
      if (optOut === "stop") {
        const { error: offErr } = await supabase.from("conversations").update({ ai_autonomy: "off" }).eq("id", conversationId).eq("tenant_id", p.tenant_id);
        if (offErr) throw new Error(`Failed to turn the AI off after STOP: ${offErr.message}`);
      }
      const known = existingConv as { external_contact_id: string; contact_phone: string | null } | null;
      optOutChanged = await saveOptOutCommand(supabase, {
        tenantId: p.tenant_id,
        provider: p.provider,
        // Everything this person is known by: this message may carry only their user id while the chat knows their phone.
        contact: {
          external_contact_id: known?.external_contact_id ?? p.external_contact_id,
          contact_phone: p.contact_phone ?? known?.contact_phone,
          bsuid: bsuid ?? p.external_contact_id,
        },
        command: optOut,
        at: p.provider_timestamp ?? new Date().toISOString(),
        text: p.content_text,
      });
      if (optOutChanged) await confirmOptOut(supabase, p, conversationId, optOut);
      // The STOP message promised "type START to turn automatic replies back on": only when this START really lifted a STOP.
      if (optOutChanged && optOut === "start") await resumeAiAfterStart(supabase, p.tenant_id, conversationId);
    }
  }

  // 2a'. WhatsApp: "can I talk to someone". Flags the chat, alerts the team, then tells the student (whatsapp-person-request.ts).
  let handedToTeam = false;
  if (p.provider === "whatsapp" && !optOut && p.attachments.length === 0) {
    const flagged = await requestPersonIfAsked(supabase, { tenantId: p.tenant_id, conversationId, channelId: p.channel_id, text: p.content_text });
    if (flagged) {
      handedToTeam = true;
      // Keep our copy current: the bump below may write meta.
      convMeta = flagged;
      convStatus = "open";
    }
  }

  // 2b. Resolve + persist any attachment descriptors (best-effort, never throws — see
  // media.ts). Only touches the network/channel token when there's actually media to
  // resolve, so the common text-only message pays zero extra cost.
  if (p.attachments.length > 0 && !attachmentsStored) {
    try {
      const { data: channelRow } = await supabase
        .from("inbox_channels")
        .select("access_token")
        .eq("id", p.channel_id)
        .maybeSingle();
      const encryptedToken = (channelRow as { access_token: string | null } | null)?.access_token;

      if (!encryptedToken) {
        throw new Error("channel has no access_token — cannot resolve inbound media");
      }
      const accessToken = decryptToken(encryptedToken);

      const resolved = await resolveAndStoreAttachments(p.attachments, {
        accessToken,
        tenantId: p.tenant_id,
        conversationId,
        messageId,
      });

      await supabase
        .from("messages")
        .update({ attachments: resolved })
        .eq("id", messageId)
        .eq("tenant_id", p.tenant_id);
    } catch (mediaErr) {
      // Couldn't even start resolving (no token / decrypt failure) — mark every
      // descriptor as failed rather than leaving attachments silently empty.
      const errMsg = mediaErr instanceof Error ? mediaErr.message : String(mediaErr);
      logger.error({ err: mediaErr, messageId, conversationId }, "processOneEvent: failed to resolve inbound media");
      await supabase
        .from("messages")
        .update({
          attachments: p.attachments.map((d) => ({
            type: d.type,
            provider_media_id: d.providerMediaId,
            filename: d.filename,
            mime_type: d.mimeType,
            error: errMsg,
          })),
        })
        .eq("id", messageId)
        .eq("tenant_id", p.tenant_id);
    }
  }

  // 2c. (runs BEFORE the unread bump and the notification, so the visitor's reply is not held up by them) Website chat and nobody handling it: start the reply this message is owed (src/lib/inbox/ai-reply/dispatch.ts decides which: a file
  // with no words gets an acknowledgement; AI on = the AI answers after a short quiet period; AI off = the hand-off follow-up or the
  // once-per-chat holding message). All of it runs in this server process, NOT through Inngest, so it keeps working when Inngest is over
  // its limit. Each run re-checks every rule; this only avoids starting work that can't possibly run. Never throws.
  // A STOP or START is a command, not a question: nothing answers it but its own confirmation above.
  if (!optOutChanged && optOut !== "stop") dispatchVisitorTurn({
    tenantId: p.tenant_id,
    conversationId,
    provider: p.provider,
    aiAutonomy: convAiAutonomy,
    assigneeType: convAssigneeType,
    attachmentOnly: !(p.content_text ?? "").trim() && p.attachments.length > 0,
    text: p.content_text,
    receivedAt: typeof p.received_at === "number" ? p.received_at : undefined,
    createdAtMs: parseProviderTimestamp(p.provider_timestamp),
  });
  // WhatsApp's own AI reply (whatsapp-ai.ts), only when neither STOP/START nor a request for a person handled this message. It
  // re-reads everything after two quiet seconds and does nothing unless every switch covers the chat.
  if (p.provider === "whatsapp" && !handedToTeam && !optOutChanged && optOut !== "stop") {
    // A closed chat the AI still has is opened first. Not for a reaction: a thumbs-up is nothing to answer.
    if (convStatus !== "open" && convAiAutonomy === "autonomous" && (p.content_text?.trim() || p.attachments.length > 0) && (await reopenForAi(supabase, p.tenant_id, conversationId))) convStatus = "open";
    scheduleWhatsappAiReply(p.tenant_id, conversationId);
  }
  mark("scheduled");

  // 3. Bump unread_count + last_message_* (runs alongside step 4). When finishing an earlier run's work, skip it if that run
  // already counted this message or a newer one has moved the chat on.
  const bumpUnread = resumed && (await alreadyCounted(supabase, p, conversationId)) ? null : supabase
    .from("conversations")
    .update({
      unread_count: currentUnread + 1,
      last_message_at: p.provider_timestamp ?? new Date().toISOString(),
      last_message_preview: messagePreview(p.content_text, p.attachments),
      last_message_direction: "inbound",
      // Remember the BSUID on the chat (merged, never dropping contact_email etc.); same write, no extra round trip.
      ...(bsuid && convMeta.wa_bsuid !== bsuid ? { meta: { ...convMeta, wa_bsuid: bsuid } } : {}),
    })
    .eq("id", conversationId)
    .eq("tenant_id", p.tenant_id)
    .then((r) => {
      mark("unread_bumped");
      return r;
    });

  // 4. Fire bell notification (non-fatal)
  try {
    const { userIds: recipientIds, title: notificationTitle } = await resolveInboundRecipients(supabase, {
      tenantId: p.tenant_id,
      provider: p.provider,
      assigneeType: convAssigneeType,
      assignedToUserId: convAssignedToUserId,
      leadId: convLeadId,
      channelId: p.channel_id,
      status: convStatus,
      meta: convMeta,
    });

    const preview = p.content_text?.slice(0, 200) ?? "";
    const senderLabel = p.contact_display_name || p.contact_phone || "Unknown";
    const link = `/inbox?conversation=${conversationId}`;

    await Promise.all(
      recipientIds.map((userId) =>
        upsertThreadNotification({
          tenantId: p.tenant_id,
          userId,
          type: NotificationTypes.INBOX_MESSAGE_RECEIVED,
          title: notificationTitle,
          message: `${senderLabel}: ${preview}`,
          link,
        })
      )
    );
  } catch (notifyErr) {
    logger.warn({ err: notifyErr, conversation_id: conversationId }, "Failed to create inbox notification (non-fatal)");
  }
  mark("notified");
  const bumped = await bumpUnread;
  if (bumped?.error) throw new Error(`Failed to update the conversation: ${bumped.error.message}`);

  // Finished: from here on a redelivery of this message is ignored.
  const { error: doneErr } = await supabase.from("messages").update({ inbound_processing_at: null }).eq("id", messageId).eq("tenant_id", p.tenant_id);
  if (doneErr) throw new Error(`Failed to mark a message as finished: ${doneErr.message}`);

  // One line per visitor message: where this function spent its time (ms since it started). Ids and numbers only, never the visitor's words.
  logger.info(
    { conversationId, queuedMs: lagMs(typeof p.received_at === "number" ? p.received_at : null, t0), stepsMs: marks },
    "Inbound processing timing"
  );
  return "done";
}

/** Did the run that died already raise the unread count for this message, or did a newer message arrive since? */
async function alreadyCounted(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  p: InboundEventPayload,
  conversationId: string
): Promise<boolean> {
  const { data, error } = await supabase
    .from("conversations")
    .select("unread_count, last_message_at")
    .eq("id", conversationId)
    .eq("tenant_id", p.tenant_id)
    .maybeSingle();
  if (error) throw new Error(`Failed to read the conversation: ${error.message}`);
  const c = data as { unread_count: number; last_message_at: string | null } | null;
  const last = Date.parse(c?.last_message_at ?? "");
  const mine = Date.parse(p.provider_timestamp ?? "");
  if (!Number.isFinite(last) || !Number.isFinite(mine)) return false;
  // Equal times with nothing unread = the chat was only created for this message, not counted yet.
  return last > mine || (last === mine && c!.unread_count > 0);
}

/** Tells the student (once) and the team. The STOP itself is already saved, so nothing here may fail the message. */
async function confirmOptOut(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  p: InboundEventPayload,
  conversationId: string,
  command: OptOutCommand
): Promise<void> {
  await writeSystemNote(supabase, {
    tenantId: p.tenant_id,
    conversationId,
    channelId: p.channel_id,
    userId: null,
    text: command === "stop" ? STOP_NOTE : START_NOTE,
  });
  await createAuditLog({ tenantId: p.tenant_id, userId: null, action: `inbox.contact_${command}`, entityType: "conversation", entityId: conversationId });
  // shortcut: if the server dies between saving the STOP and this line, the student gets no confirmation (the STOP still holds);
  // upgrade by remembering on the opt-out row that the confirmation went out.
  try {
    const sent = await sendMessage({
      tenantId: p.tenant_id,
      conversationId,
      content: command === "stop" ? STOP_CONFIRMATION : START_CONFIRMATION,
      author: { type: "ai_agent", aiMetadata: { source: "opt_out", kind: `${command}_confirmation` } },
      optOutConfirmation: true,
    });
    if (sent.status === "failed") logger.warn({ conversationId, err: sent.error }, "inbox: the STOP/START confirmation was not sent");
  } catch (err) {
    logger.warn({ conversationId, err: err instanceof Error ? err.message : String(err) }, "inbox: the STOP/START confirmation was not sent");
  }
}

/**
 * A brand-new website chat starts with AI on ("autonomous") when its channel has AI replies switched on and the server is set
 * up for it; everything else starts off, as before. A lookup that fails means "off".
 */
async function initialAiAutonomy(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  p: InboundEventPayload,
  leadId: string | null,
  bsuid: string | null
): Promise<"autonomous" | "off"> {
  // WhatsApp has its own switches (whatsapp-ai-config.ts); the website chat's below never turn it on.
  if (p.provider === "whatsapp") {
    return initialWhatsappAi(supabase, { tenantId: p.tenant_id, channelId: p.channel_id, externalContactId: p.external_contact_id, contactPhone: p.contact_phone, bsuid, leadId });
  }
  if (p.provider !== "chatwoot" || !aiReplyServerEnabled()) return "off";
  const { data } = await supabase.from("inbox_channels").select("meta").eq("id", p.channel_id).eq("tenant_id", p.tenant_id).maybeSingle();
  return readAiReplyConfig((data as { meta?: unknown } | null)?.meta).enabled ? "autonomous" : "off";
}

// Builds a Postgres POSIX regex (the `~` operator) that matches a phone value whose
// trailing digits — once any non-digit separators (spaces, dashes, parens, dots) are
// stripped out — equal `digits`. Unlike a plain `LIKE '%suffix'`, this still matches
// when the stored value has a separator INSIDE the trailing block, e.g. suffix
// "9812345678" against a stored "+977-981-2345678" (dash falls between digit 3 and 4
// of the local number) — a real, common Nepali formatting style LIKE cannot see
// because the literal substring "9812345678" never appears contiguously in that string.
// No new index/migration: same unindexed scan LIKE already did, just a different operator.
function buildSeparatorRobustSuffixRegex(digits: string): string {
  const digitPattern = digits.split("").join("[^0-9]*");
  return `${digitPattern}[^0-9]*$`;
}

// Decision D: match incoming phone to exactly ONE existing lead by trailing digits AND country code
// (EDGEX-279: +91 7624807563 must not link to +977-07624807563). Bare stored numbers count as the
// default dial code (+977, not tenant-specific), like parseStoredPhone everywhere else.
// 0 matches or >1 matches → null (never auto-create).
export async function resolveLeadByPhone(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  tenantId: string,
  rawPhone: string | null
): Promise<string | null> {
  if (!rawPhone) return null;

  const normalized = normalizePhone(rawPhone);
  if (!normalized) return null;

  const allDigits = normalized.replace(/\D/g, "");
  if (allDigits.length < 8) return null;

  const suffix = allDigits.length >= 10 ? allDigits.slice(-10) : allDigits;
  if (suffix.length < 7) return null;

  const { data: candidates } = await supabase
    .from("leads")
    .select("id, phone")
    .eq("tenant_id", tenantId)
    .is("deleted_at", null)
    .eq("is_final", true)
    .filter("phone", "match", buildSeparatorRobustSuffixRegex(suffix));

  const senderDial = parseStoredPhone(normalized).dialCode;
  const sameCountry = ((candidates ?? []) as { id: string; phone: string | null }[]).filter(
    (c) => c.phone && parseStoredPhone(c.phone).dialCode === senderDial
  );
  return sameCountry.length === 1 ? sameCountry[0].id : null;
}

// Web chat: match an incoming email to exactly ONE existing lead via the generated
// normalized_email column (same column lib/leads/dedup.ts resolves on).
// 0 or >1 matches → null. Never auto-creates a lead.
async function resolveLeadByEmail(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  tenantId: string,
  rawEmail: string | null
): Promise<string | null> {
  const normalized = normalizeEmail(rawEmail);
  if (!normalized) return null;

  const { data: matches } = await supabase
    .from("leads")
    .select("id")
    .eq("tenant_id", tenantId)
    .is("deleted_at", null)
    .eq("is_final", true)
    .eq("normalized_email", normalized);

  if (!matches || matches.length !== 1) return null;
  return (matches[0] as { id: string }).id;
}

// Phone first (existing behaviour, unchanged); email only when the phone gave no single
// match AND the provider supplied an email, so WhatsApp traffic issues no extra query.
export async function resolveLeadForContact(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  tenantId: string,
  rawPhone: string | null,
  rawEmail: string | null
): Promise<string | null> {
  const byPhone = await resolveLeadByPhone(supabase, tenantId, rawPhone);
  if (byPhone) return byPhone;
  if (!rawEmail) return null;
  return resolveLeadByEmail(supabase, tenantId, rawEmail);
}

/** EDGEX-280: re-reads the chat and, when it has name + country + phone/email, links or creates its lead. Returns the lead id, or null. Never throws. */
export async function ensureLeadForConversation(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  tenantId: string,
  conversationId: string
): Promise<string | null> {
  try {
    const { data: fresh } = await supabase
      .from("conversations")
      .select("id, lead_id, provider, contact_display_name, contact_phone, meta")
      .eq("id", conversationId)
      .eq("tenant_id", tenantId)
      .maybeSingle();
    if (!fresh) return null;
    const f = fresh as unknown as AutoLeadConversation;
    return await ensureWebsiteChatLead(
      f,
      websiteChatLeadDeps(supabase, tenantId, f.id, () =>
        resolveLeadForContact(supabase, tenantId, f.contact_phone, typeof f.meta?.contact_email === "string" ? f.meta.contact_email : null)
      )
    );
  } catch (err) {
    logger.warn({ conversationId, err: err instanceof Error ? err.message : String(err) }, "Website chat auto lead failed (non-fatal)");
    return null;
  }
}

export interface ContactRow {
  id: string;
  contact_phone: string | null;
  contact_display_name: string | null;
  meta: Record<string, unknown> | null;
}

/** Fill in a missing phone, name or email from the message's sender. A new phone also refreshes the callback task. True if it changed something. Never throws. */
export async function refreshContactDetails(
  supabase: Awaited<ReturnType<typeof createServiceClient>>,
  p: EventRow["payload"],
  conv: ContactRow
): Promise<boolean> {
  try {
    const phone = p.contact_phone?.trim() || null;
    const name = p.contact_display_name?.trim() || null;
    const email = p.contact_email?.trim() || null;
    const patch: Record<string, unknown> = {};
    if (phone && !conv.contact_phone) patch.contact_phone = phone;
    // A website visitor starts as Chatwoot's generated handle; the name they type replaces it.
    if (name && (!conv.contact_display_name || (isAnonymousVisitorHandle(conv.contact_display_name) && !isAnonymousVisitorHandle(name)))) patch.contact_display_name = name;
    const country = p.contact_country?.trim() || null;
    if ((email && !conv.meta?.contact_email) || (country && !conv.meta?.contact_country)) {
      patch.meta = { ...(conv.meta ?? {}), ...(email && !conv.meta?.contact_email ? { contact_email: email } : {}), ...(country && !conv.meta?.contact_country ? { contact_country: country } : {}) };
    }
    if (Object.keys(patch).length === 0) return false;
    const { error } = await supabase.from("conversations").update(patch).eq("id", conv.id).eq("tenant_id", p.tenant_id);
    if (error) throw new Error(error.message);
    if (patch.contact_phone) {
      await updateCallbackTaskContact(p.tenant_id, conv.id, {
        name: conv.contact_display_name ?? name,
        phone: patch.contact_phone as string,
        email: (typeof conv.meta?.contact_email === "string" ? (conv.meta.contact_email as string) : null) ?? email,
      });
    }
    return true;
  } catch (err) {
    logger.warn({ conversationId: conv.id, err: err instanceof Error ? err.message : String(err) }, "Could not refresh the visitor's contact details (non-fatal)");
    return false;
  }
}
