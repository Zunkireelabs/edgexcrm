// WhatsApp: a student asks for a person. Works without any AI, and only when the chat's channel has "Counselors must accept"
// switched on. Order matters: the team is alerted FIRST, the student is told second, so a slow send never delays a person.
// If nobody has accepted after five minutes, the once-a-minute sweeper tells the student and creates a call-back task.

import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "@/lib/logger";
import { createServiceClient } from "@/lib/supabase/server";
import { NotificationTypes, upsertThreadNotification } from "@/lib/notifications";
import { channelAcceptRequired, listInboxMemberIds } from "./claim";
import { OWNERLESS_FILTER, ownerOf } from "./claim-rules";
import { sendMessage } from "./send-message";
import { readNeedsHuman } from "./ai-reply/config";
import { CALLBACK_TASK_META_KEY, createCallbackTask } from "./ai-reply/callback-task";
import { closedSentence, isOpen, readOfficeHours } from "./ai-reply/office-hours";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any>;
type Meta = Record<string, unknown>;

export const ASKED_MESSAGE = "Of course. I'm asking a counselor to join this chat.";
export const BUSY_MESSAGE = "All our counselors are busy right now. We have your information, and one of us will contact you soon on this number.";
export const WAIT_BEFORE_BUSY_MS = 5 * 60_000;

/** conversations.meta.wa_request: the student's latest request for a person, and how far it got. */
const REQUEST_KEY = "wa_request";
type RequestState = "waiting" | "busy" | "accepted";

const GREETING = "((hi|hello|hey|namaste|sir|madam|maam|mam|dai|didi|please) )*";
const PERSON = "((a|an|the|your) )?(real )?(someone|somebody|person|human( agent| being)?|counsell?or|agent)";
const END = "( please)?( now)?";
const NP_PERSON = "(manche|manchhe|manxe|counsell?or|agent)";
// Each pattern must cover the WHOLE message, so a word inside another question ("what is the counselor fee") or a
// negation ("don't call me") is not a request.
const REQUESTS: RegExp[] = [
  `((a|an) )?(real person|human|counsell?or|agent)${END}`,
  `((can|could|may) i |i want to |i would like to |i d like to |i need to )?(please )?(talk|speak) (to|with) ${PERSON}( about .+)?${END}`,
  `(i )?(need|want) ((a|an|your) )?(real person|human|counsell?or|agent)( about .+)?${END}`,
  `((can|could) you )?(please )?connect me (with|to) ${PERSON}${END}`,
  `((can|could) (you|someone) )?(please )?call me( back)?( please)?( now| today| tomorrow| later| asap)?( please)?`,
  `(म |मलाई )?(मान्छे|काउन्सेलर|काउन्सिलर) ?(सँग|संग|सित) कुरा गर्न(ु)? ?(चाहन्छु|छ|पाइन्छ|मिल्छ|मन छ)`,
  `(मलाई )?(काउन्सेलर|काउन्सिलर) चाहियो`,
  `(ma |malai )?${NP_PERSON} ?(sanga|sang|sita)( nai)? kura garn[au] (cha|chha|xa|chahanchu|paincha|painxa|milcha|milxa|man cha|man xa)`,
  `(ma |malai )?${NP_PERSON} (chahiyo|chaiyo)`,
].map((body) => new RegExp(`^${GREETING}(?:${body})$`));

/** Pure. Is this whole message a student asking to talk to a person? */
export function isAskForPerson(text: string | null | undefined): boolean {
  const t = (text ?? "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\u200b-\u200d\ufe0f\ufeff]/g, "")
    .replace(/[\p{P}\p{S}\s]+/gu, " ")
    .trim();
  return t.length > 0 && t.length < 200 && REQUESTS.some((r) => r.test(t));
}

function readRequest(meta: unknown): { at: string; state: RequestState } | null {
  const raw = (meta as { wa_request?: { at?: unknown; state?: unknown } } | null | undefined)?.wa_request;
  return raw && typeof raw.at === "string" && typeof raw.state === "string" ? { at: raw.at, state: raw.state as RequestState } : null;
}

/** Was this chat waiting for everyone within the last day? Lets the loser of an Accept race hear who won. */
export function wasRecentlyWaiting(meta: unknown, now: number): boolean {
  const req = readRequest(meta);
  return !!req && now - Date.parse(req.at) < 24 * 3600_000;
}

/** The chat's meta as Accept should leave it: the request is answered. */
export function acceptedRequestMeta(meta: Meta | null): Meta | null {
  const req = readRequest(meta);
  return meta && req ? { ...meta, [REQUEST_KEY]: { ...req, state: "accepted" } } : meta;
}

export interface HandOverRequest {
  tenantId: string;
  conversationId: string;
  reason: "asked_for_person" | "out_of_knowledge" | "ai_stopped";
  /** The exact cause, when the AI is the one handing over (EDGEX-291). */
  detail?: string;
  /** What the team reads in the alert, after the student's name. */
  teamText: string;
  /** What the student is told, after the alert has gone out. null = nothing is sent (the AI was stopped; the student need not know). */
  studentText: string | null;
  /** Start the "nobody accepted in five minutes" step (default). false = no waiting state, so that step never messages the student. */
  startFiveMinutes?: boolean;
  /** Only hand over while the AI is still on for this chat. If a person, STOP or anything else got there first, do nothing. */
  onlyWhileAiIsOn?: boolean;
  now?: number;
}

/**
 * Hands a WhatsApp chat to the team: flags it (which switches the AI off and starts the five minutes), alerts everyone with
 * the Inbox, then tells the student. Always in that order. Returns the chat's new meta, or null when nothing was done (someone
 * owns it, it is already waiting, or `onlyWhileAiIsOn` and it isn't). Throws only if the flag can't be read or saved.
 */
export async function handOverToTeam(db: Db, req: HandOverRequest): Promise<Meta | null> {
  const { tenantId, conversationId } = req;
  const { data, error } = await db
    .from("conversations")
    .select("status, assignee_type, assigned_to_user_id, meta, contact_display_name, contact_phone")
    .eq("id", conversationId)
    .eq("tenant_id", tenantId)
    .eq("provider", "whatsapp")
    .maybeSingle();
  if (error) throw new Error(`Failed to read the chat for a person request: ${error.message}`);
  const conv = data as { status: string; assignee_type: string | null; assigned_to_user_id: string | null; meta: Meta | null; contact_display_name: string | null; contact_phone: string | null } | null;
  // Already waiting = open AND flagged AND nobody's. A flag left on a closed or snoozed chat is old: this is a new request.
  if (!conv || ownerOf(conv) || (conv.status === "open" && readNeedsHuman(conv.meta))) return null;

  const at = new Date(req.now ?? Date.now()).toISOString();
  // A WhatsApp chat lasts forever: the task from an earlier request must not stop this one getting its own.
  const { [CALLBACK_TASK_META_KEY]: _oldTask, ...kept } = conv.meta ?? {};
  void _oldTask;
  const meta: Meta = { ...kept, needs_human: { at, reason: req.reason, ...(req.detail && { detail: req.detail }) }, ...(req.startFiveMinutes === false ? {} : { [REQUEST_KEY]: { at, state: "waiting" } }) };

  // One conditional write: only while nobody owns it and it isn't already waiting.
  let write = db
    .from("conversations")
    .update({ status: "open", ai_autonomy: "off", meta })
    .eq("id", conversationId)
    .eq("tenant_id", tenantId)
    .or(OWNERLESS_FILTER)
    // the same rule as above, in the write itself: of two runs at once, the second finds it open and flagged
    .or("status.neq.open,meta->needs_human.is.null");
  if (req.onlyWhileAiIsOn) write = write.eq("ai_autonomy", "autonomous").eq("status", "open");
  const { data: flagged, error: flagErr } = await write.select("id").maybeSingle();
  if (flagErr) throw new Error(`Failed to flag a person request: ${flagErr.message}`);
  if (!flagged) return null;

  try {
    const who = conv.contact_display_name || conv.contact_phone || "A student";
    const userIds = await listInboxMemberIds(db, tenantId);
    await Promise.all(
      userIds.map((userId) =>
        upsertThreadNotification({
          tenantId,
          userId,
          type: NotificationTypes.INBOX_MESSAGE_RECEIVED,
          title: "WhatsApp chat · waiting for a counselor",
          message: `${who} ${req.teamText}`,
          link: `/inbox?conversation=${conversationId}`,
        })
      )
    );
  } catch (err) {
    logger.warn({ conversationId, err: err instanceof Error ? err.message : String(err) }, "inbox: the person-request alert failed");
  }

  if (req.studentText !== null) await sendAutomatic(tenantId, conversationId, req.studentText, req.detail ?? "person_request");
  return meta;
}

/**
 * Called for each inbound WhatsApp text. When it is a request for a person and nobody owns the chat, hands the chat to the
 * team. Returns the chat's new meta, or null when nothing was done (not a request, switch off, already owned or waiting).
 */
export async function requestPersonIfAsked(
  db: Db,
  args: { tenantId: string; conversationId: string; channelId: string; text: string | null; now?: number }
): Promise<Meta | null> {
  if (!isAskForPerson(args.text)) return null;
  if (!(await channelAcceptRequired(db, args.tenantId, "whatsapp", args.channelId))) return null;
  return handOverToTeam(db, {
    tenantId: args.tenantId,
    conversationId: args.conversationId,
    reason: "asked_for_person",
    teamText: "asked to talk to a counselor",
    studentText: ASKED_MESSAGE,
    now: args.now,
  });
}

/** An automatic message: it goes through sendMessage(), so STOP and the 24-hour window hold it back. Never throws. */
async function sendAutomatic(tenantId: string, conversationId: string, content: string, kind: string): Promise<void> {
  try {
    const sent = await sendMessage({ tenantId, conversationId, content, author: { type: "system" } });
    if (sent.status === "failed") logger.warn({ conversationId, kind, err: sent.error }, "inbox: an automatic WhatsApp message was not sent");
  } catch (err) {
    logger.warn({ conversationId, kind, err: err instanceof Error ? err.message : String(err) }, "inbox: an automatic WhatsApp message was not sent");
  }
}

/** The office hours to speak by: the channel's own if it has them, else the company's website chat's, else the default. */
async function hoursMetaFor(db: Db, tenantId: string, channelMeta: unknown): Promise<unknown> {
  if ((channelMeta as { website_chat_ai?: unknown } | null)?.website_chat_ai) return channelMeta;
  const { data } = await db.from("inbox_channels").select("meta").eq("tenant_id", tenantId).eq("provider", "chatwoot").maybeSingle();
  return (data as { meta?: unknown } | null)?.meta ?? null;
}

/**
 * One pass of the five-minute step, for every company. Taking a chat is one conditional update (still nobody's, still the
 * same unanswered request), so it runs once per request and an Accept always beats it. Never throws. The AI is not touched.
 */
export async function sweepPersonRequests(now: number = Date.now(), client?: Db): Promise<number> {
  let done = 0;
  try {
    const db = client ?? (await createServiceClient());
    const { data, error } = await db
      .from("conversations")
      .select("id, tenant_id, channel_id")
      .eq("provider", "whatsapp")
      .eq("status", "open")
      .eq("meta->wa_request->>state", "waiting")
      .lte("meta->wa_request->>at", new Date(now - WAIT_BEFORE_BUSY_MS).toISOString())
      .or(OWNERLESS_FILTER)
      .limit(50);
    if (error) throw new Error(error.message);

    for (const row of (data ?? []) as { id: string; tenant_id: string; channel_id: string }[]) {
      try {
        const { data: ch } = await db.from("inbox_channels").select("meta").eq("id", row.channel_id).eq("tenant_id", row.tenant_id).maybeSingle();
        const channelMeta = (ch as { meta?: { accept_required?: unknown } | null } | null)?.meta ?? null;
        if (channelMeta?.accept_required !== true) continue;

        // Read again right before the write, so the meta we put back is current.
        const { data: fresh } = await db.from("conversations").select("meta").eq("id", row.id).eq("tenant_id", row.tenant_id).maybeSingle();
        const meta = (fresh as { meta: Meta | null } | null)?.meta ?? null;
        const req = readRequest(meta);
        if (!meta || !req || req.state !== "waiting" || !readNeedsHuman(meta)) continue;

        const { data: won } = await db
          .from("conversations")
          .update({ meta: { ...meta, [REQUEST_KEY]: { ...req, state: "busy" } } })
          .eq("id", row.id)
          .eq("tenant_id", row.tenant_id)
          .eq("status", "open")
          .eq("meta->wa_request->>state", "waiting")
          .eq("meta->wa_request->>at", req.at)
          .or(OWNERLESS_FILTER)
          .select("id")
          .maybeSingle();
        if (!won) continue;
        done++;

        // shortcut: a crash between the update above and here skips this request's task and message; upgrade with a lease
        // like messages.inbound_processing_at if it ever shows up.
        const hoursMeta = await hoursMetaFor(db, row.tenant_id, channelMeta);
        await createCallbackTask({ tenantId: row.tenant_id, conversationId: row.id, channelMeta: hoursMeta, now, channel: "whatsapp" });
        // A counselor may have accepted while the task was being made: "all our counselors are busy" would then be wrong.
        const { data: latest, error: latestErr } = await db.from("conversations").select("assignee_type, assigned_to_user_id").eq("id", row.id).eq("tenant_id", row.tenant_id).maybeSingle();
        if (latestErr || !latest || ownerOf(latest as { assignee_type: string | null; assigned_to_user_id: string | null })) continue;
        const hours = readOfficeHours(hoursMeta);
        await sendAutomatic(row.tenant_id, row.id, isOpen(now, hours) ? BUSY_MESSAGE : closedSentence(now, hours), "person_request_busy");
      } catch (err) {
        logger.warn({ conversationId: row.id, err: err instanceof Error ? err.message : String(err) }, "inbox: the five-minute WhatsApp step failed for a chat");
      }
    }
  } catch (err) {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, "inbox: the five-minute WhatsApp step failed");
  }
  return done;
}
