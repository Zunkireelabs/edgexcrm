// Restart recovery and an inbound retry that does not depend on Inngest. Once a minute, inside this server process:
//   (a) inbox.inbound_received events still "pending" (the webhook's after() failed or the server restarted) → process them again;
//   (b) open, unowned Admizz website chats whose newest message is the visitor's, with no reply after it → start the reply the message
//       is owed, exactly as a fresh message would;
//   (c) hand-offs no person has picked up for HANDOFF_AI_RESUME_MS (2 min), even when the visitor wrote nothing since → the "busy, we'll
//       call you back" message, the callback task, and the AI answering again (handoff.ts runProactiveHandoff).
// Both are safe to repeat: message insert is idempotent and every reply run re-checks all its rules. NOT Inngest (its Hobby limit once
// stopped every run). The selection rules are pure functions (below) so they are tested without a database.

import { logger } from "@/lib/logger";
import { createServiceClient } from "@/lib/supabase/server";
import { ownerOf } from "@/lib/inbox/claim-rules";
import { processInboundEventsByIds } from "@/lib/inbox/process-inbound";
import { AI_REPLY_INDUSTRY, HANDOFF_AI_RESUME_MS, QUICK_INBOUND_ATTEMPTS, readNeedsHuman } from "./config";
import { dispatchVisitorTurn, type VisitorTurn } from "./dispatch";
import { runProactiveHandoff } from "./handoff";
import { realHandoffDeps } from "./handoff-deps";
import { aiReplyPending } from "./scheduler";
import { sweepCallbackTasks } from "@/lib/inbox/ai-reply/callback-task";
import { sweepPersonRequests } from "@/lib/inbox/whatsapp-person-request";
import { stopWhatsappAiWhereNotCovered, sweepWhatsappAi } from "@/lib/inbox/whatsapp-ai";

export const SWEEP_INTERVAL_MS = 60_000;
export const SWEEP_FIRST_DELAY_MS = 20_000;
/** A message younger than this may simply still be in flight; older than the max, nobody is waiting any more. */
export const SWEEP_MIN_AGE_MS = 30_000;
export const SWEEP_MAX_EVENT_AGE_MS = 24 * 60 * 60_000;
export const SWEEP_MAX_CHAT_AGE_MS = 30 * 60_000;
export const SWEEP_CAP = 50;
/** The sweeper tries one waiting message at most this many times in this process, so a broken reply cannot be retried forever. */
export const SWEEP_MAX_ATTEMPTS = 3;

export interface PendingEvent { id: string; created_at: string }

/** Pure. Oldest first, 30 s to 24 h old, at most `cap`. */
export function selectStuckEvents(events: PendingEvent[], now: number, cap: number = SWEEP_CAP): string[] {
  return events
    .filter((e) => {
      const age = now - Date.parse(e.created_at);
      return Number.isFinite(age) && age >= SWEEP_MIN_AGE_MS && age < SWEEP_MAX_EVENT_AGE_MS;
    })
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
    .slice(0, cap)
    .map((e) => e.id);
}

export interface ChatCandidate {
  id: string;
  tenant_id: string;
  provider: string;
  status: string;
  ai_autonomy: string;
  assignee_type: string | null;
  assigned_to_user_id: string | null;
  /** The chat's newest message that is not a team-only note, or null. */
  last: { id: string; author_type: string; content_text: string | null; created_at: string; has_attachments: boolean } | null;
}

/** Pure. Open, unowned website chats whose newest message is the visitor's, 30 s to 30 min old, not pending here, not given up on. Oldest first. */
export function selectStuckChats(
  chats: ChatCandidate[],
  now: number,
  opts: { isPending: (conversationId: string) => boolean; isGivenUp?: (c: ChatCandidate) => boolean; cap?: number }
): ChatCandidate[] {
  return chats
    .filter((c) => {
      if (c.provider !== "chatwoot" || c.status !== "open") return false;
      if (ownerOf(c)) return false;
      if (!c.last || c.last.author_type !== "customer") return false;
      const age = now - Date.parse(c.last.created_at);
      if (!Number.isFinite(age) || age < SWEEP_MIN_AGE_MS || age >= SWEEP_MAX_CHAT_AGE_MS) return false;
      if (opts.isPending(c.id)) return false;
      if (opts.isGivenUp?.(c)) return false;
      return true;
    })
    .sort((a, b) => Date.parse(a.last!.created_at) - Date.parse(b.last!.created_at))
    .slice(0, opts.cap ?? SWEEP_CAP);
}

export interface HandoffCandidate {
  id: string;
  tenant_id: string;
  assignee_type: string | null;
  assigned_to_user_id: string | null;
  meta: unknown;
}

/**
 * Pure. Chats whose hand-off is at least HANDOFF_AI_RESUME_MS old (and not older than a chat nobody waits on any more), that the AI has not
 * already resumed since, and that nobody owns. Oldest hand-off first. The run itself re-checks everything.
 */
export function selectHandoffsDue(chats: HandoffCandidate[], now: number, cap: number = SWEEP_CAP): HandoffCandidate[] {
  const due: { c: HandoffCandidate; at: number }[] = [];
  for (const c of chats) {
    if (ownerOf(c)) continue;
    const needs = readNeedsHuman(c.meta);
    const at = needs ? Date.parse(needs.at) : NaN;
    if (!Number.isFinite(at)) continue;
    const age = now - at;
    if (age < HANDOFF_AI_RESUME_MS || age >= SWEEP_MAX_CHAT_AGE_MS) continue;
    const resumed = Date.parse(String((c.meta as { ai_resumed_at?: unknown } | null)?.ai_resumed_at ?? ""));
    if (Number.isFinite(resumed) && resumed >= at) continue;
    due.push({ c, at });
  }
  return due.sort((a, b) => a.at - b.at).slice(0, cap).map((d) => d.c);
}

export function turnOf(c: ChatCandidate): VisitorTurn {
  return {
    tenantId: c.tenant_id,
    conversationId: c.id,
    provider: c.provider,
    aiAutonomy: c.ai_autonomy,
    assigneeType: c.assignee_type,
    attachmentOnly: !!c.last && !(c.last.content_text ?? "").trim() && c.last.has_attachments,
  };
}

/** conversation id -> { message id, tries }: how often this process has already tried the chat's current waiting message. */
const attempts = new Map<string, { messageId: string; tries: number }>();

export interface SweepSummary { eventsFound: number; eventsProcessed: number; chatsFound: number; chatsStarted: number; handoffsDue: number; handoffsResumed: number; errors: number }

/** One pass. Never throws. */
export async function sweepOnce(now: number = Date.now(), alongside?: (db: Awaited<ReturnType<typeof createServiceClient>>) => void): Promise<SweepSummary> {
  const summary: SweepSummary = { eventsFound: 0, eventsProcessed: 0, chatsFound: 0, chatsStarted: 0, handoffsDue: 0, handoffsResumed: 0, errors: 0 };
  try {
    const db = await createServiceClient();
    alongside?.(db);
    // Cross-tenant by nature, so every query is limited to the tenants of the one industry that has AI website chat.
    const { data: tenantRows, error: tenantErr } = await db.from("tenants").select("id").eq("industry_id", AI_REPLY_INDUSTRY);
    if (tenantErr) throw new Error(tenantErr.message);
    const tenantIds = ((tenantRows ?? []) as { id: string }[]).map((t) => t.id);
    if (tenantIds.length === 0) return summary;

    // (a) inbound events nobody processed
    try {
      const { data: events, error } = await db
        .from("events")
        .select("id, created_at")
        .eq("type", "inbox.inbound_received")
        .eq("status", "pending")
        .in("tenant_id", tenantIds)
        .lt("attempts", QUICK_INBOUND_ATTEMPTS) // the rest are left to the 15-minute job, so they can't fill every pass
        .lt("created_at", new Date(now - SWEEP_MIN_AGE_MS).toISOString())
        .gt("created_at", new Date(now - SWEEP_MAX_EVENT_AGE_MS).toISOString())
        .order("created_at", { ascending: true })
        .limit(SWEEP_CAP);
      if (error) throw new Error(error.message);
      const ids = selectStuckEvents((events ?? []) as PendingEvent[], now);
      summary.eventsFound = ids.length;
      if (ids.length) {
        const result = await processInboundEventsByIds(ids);
        summary.eventsProcessed = result.processed;
        summary.errors += result.errors;
      }
    } catch (err) {
      summary.errors++;
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, "Sweeper: inbound events step failed");
    }

    // (b) website chats where the visitor is waiting
    try {
      const { data: convs, error } = await db
        .from("conversations")
        .select("id, tenant_id, provider, status, ai_autonomy, assignee_type, assigned_to_user_id")
        .in("tenant_id", tenantIds)
        .eq("provider", "chatwoot")
        .eq("status", "open")
        .eq("last_message_direction", "inbound")
        .gte("last_message_at", new Date(now - SWEEP_MAX_CHAT_AGE_MS).toISOString())
        .lte("last_message_at", new Date(now - SWEEP_MIN_AGE_MS).toISOString())
        .order("last_message_at", { ascending: true })
        .limit(SWEEP_CAP * 2);
      if (error) throw new Error(error.message);
      const rows = ((convs ?? []) as Omit<ChatCandidate, "last">[]).filter((c) => !ownerOf(c)).slice(0, SWEEP_CAP * 2);
      if (rows.length) {
        const { data: msgs, error: msgErr } = await db
          .from("messages")
          .select("id, conversation_id, tenant_id, author_type, content_text, created_at, attachments")
          .in("tenant_id", tenantIds)
          .in("conversation_id", rows.map((r) => r.id))
          .gte("created_at", new Date(now - SWEEP_MAX_CHAT_AGE_MS - 5 * 60_000).toISOString())
          .order("created_at", { ascending: false })
          .limit(1000);
        if (msgErr) throw new Error(msgErr.message);
        const newest = new Map<string, ChatCandidate["last"]>();
        for (const m of (msgs ?? []) as { id: string; conversation_id: string; author_type: string; content_text: string | null; created_at: string; attachments: unknown }[]) {
          if (m.author_type === "system" || newest.has(m.conversation_id)) continue;
          newest.set(m.conversation_id, { id: m.id, author_type: m.author_type, content_text: m.content_text, created_at: m.created_at, has_attachments: Array.isArray(m.attachments) && m.attachments.length > 0 });
        }
        const candidates: ChatCandidate[] = rows.map((r) => ({ ...r, last: newest.get(r.id) ?? null }));
        const stuck = selectStuckChats(candidates, now, {
          isPending: aiReplyPending,
          isGivenUp: (c) => {
            const a = attempts.get(c.id);
            return !!a && a.messageId === c.last?.id && a.tries >= SWEEP_MAX_ATTEMPTS;
          },
        });
        summary.chatsFound = stuck.length;
        for (const c of stuck) {
          const prev = attempts.get(c.id);
          attempts.set(c.id, { messageId: c.last!.id, tries: prev && prev.messageId === c.last!.id ? prev.tries + 1 : 1 });
          if (dispatchVisitorTurn(turnOf(c)) !== "none") summary.chatsStarted++;
        }
        if (attempts.size > 5_000) attempts.clear();
      }
    } catch (err) {
      summary.errors++;
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, "Sweeper: waiting chats step failed");
    }

    // (c) hand-offs nobody picked up
    try {
      const { data: handed, error } = await db
        .from("conversations")
        .select("id, tenant_id, assignee_type, assigned_to_user_id, meta")
        .in("tenant_id", tenantIds)
        .eq("provider", "chatwoot")
        .eq("status", "open")
        .eq("ai_autonomy", "off")
        .gte("last_message_at", new Date(now - SWEEP_MAX_CHAT_AGE_MS - HANDOFF_AI_RESUME_MS).toISOString())
        .order("last_message_at", { ascending: true })
        .limit(SWEEP_CAP * 4);
      if (error) throw new Error(error.message);
      const due = selectHandoffsDue((handed ?? []) as HandoffCandidate[], now);
      summary.handoffsDue = due.length;
      for (const c of due) {
        const result = await runProactiveHandoff({ tenantId: c.tenant_id, conversationId: c.id }, realHandoffDeps(), now);
        if (result.done === "resumed") summary.handoffsResumed++;
      }
    } catch (err) {
      summary.errors++;
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, "Sweeper: hand-off step failed");
    }
  } catch (err) {
    summary.errors++;
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, "Sweeper pass failed");
  }
  // Counts only, never message text or names.
  if (summary.eventsFound || summary.chatsFound || summary.handoffsDue || summary.errors) logger.info(summary, "Sweeper pass");
  else logger.debug(summary, "Sweeper pass (nothing to do)");
  return summary;
}

const g = globalThis as unknown as { __edgexAiSweeper?: boolean };

/** Start the sweeper once per process: a pass 20 s after start, then every 60 s. Returns false when it was already started. */
export function startAiReplySweeper(): boolean {
  if (g.__edgexAiSweeper) return false;
  g.__edgexAiSweeper = true;
  const tick = () => {
    // WhatsApp's "nobody accepted in five minutes" rides the same timer, for every company; the website steps are untouched.
    void sweepOnce(Date.now(), (db) => {
      void sweepPersonRequests(Date.now(), db);
      void sweepCallbackTasks(db); // EDGEX-307: a call-back whose lead got a counselor later
      void sweepWhatsappAi(Date.now(), db as Parameters<typeof sweepWhatsappAi>[1]);
      // EDGEX-292: runs with the server switch off too, so a stopped AI never leaves chats saying "AI replying"
      void stopWhatsappAiWhereNotCovered(db as Parameters<typeof stopWhatsappAiWhereNotCovered>[0]);
    }).catch(() => {});
  };
  setTimeout(tick, SWEEP_FIRST_DELAY_MS);
  setInterval(tick, SWEEP_INTERVAL_MS);
  return true;
}
