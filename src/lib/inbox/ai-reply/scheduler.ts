// Runs an AI reply a few seconds after a visitor's LAST message, inside this server process. Not Inngest: the Hobby plan's
// monthly limit stops Inngest starting any new run, which silently turned AI replies off (2026-11-25). The inbound message
// handling already runs in this process too, so this adds no new place for things to fail.
//
// What it guarantees:
//  - a burst of messages restarts one timer, so the chat gets ONE answer;
//  - never two runs for the same chat at once (a message that arrives mid-run queues one more run afterwards);
//  - a run that fails (search failed or too slow, empty answer, send failed, or a thrown error) is never silent: the visitor gets ONE
//    "sorry for the wait" message for that turn and the team is told (failure.ts); the AI stays on;
//  - one "AI reply timing" log line per run (no visitor words).
// What it does not: a pending timer is lost if the server restarts in those few seconds (the visitor's message is already
// saved and the chat is still listed as waiting, so a counsellor still sees it).

import { logger } from "@/lib/logger";
import { AI_REPLY_DEBOUNCE_MS } from "./config";
import { lagMs } from "./timing";
import { realAiReplyDeps } from "./deps";
import { handleAiFailure } from "./failure";
import { realFailureDeps } from "./failure-deps";
import { aiFailedReason, runAiReply, type AiReplyResult } from "./run";

export interface AiReplyRequest {
  tenantId: string;
  conversationId: string;
  /** When the webhook reached this server (ms), and the visitor message's own created_at (ms, null when unknown). For the timing line only. */
  receivedAt?: number;
  createdAtMs?: number | null;
}

export interface SchedulerOptions {
  run: (ev: AiReplyRequest) => Promise<AiReplyResult>;
  debounceMs?: number;
  /**
   * The AI was on but could not answer (reason: search_timeout | search_error | empty_answer | send_failed | error): the visitor still gets
   * a reply. Resolves with how long that reply took to send, for the timing line. Must not throw.
   */
  onAiFailed?: (ev: AiReplyRequest, reason: string) => Promise<{ sendMs: number | null } | void> | { sendMs: number | null } | void;
}

export function createAiReplyScheduler(opts: SchedulerOptions) {
  const delay = opts.debounceMs ?? AI_REPLY_DEBOUNCE_MS;
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const running = new Set<string>();
  const again = new Map<string, AiReplyRequest>();

  async function execute(ev: AiReplyRequest, scheduledAt: number): Promise<void> {
    const key = ev.conversationId;
    if (running.has(key)) {
      again.set(key, ev); // a run is in flight: go once more when it ends, so the newest words get answered
      return;
    }
    running.add(key);
    const startedAt = Date.now();
    let rerun = false;
    let outcome = "skipped:unknown";
    let timing: { searchMs: number | null; mode: string | null; sendMs: number | null } = { searchMs: null, mode: null, sendMs: null };
    try {
      let result: AiReplyResult | null = null;
      try {
        result = await opts.run(ev);
        timing = { searchMs: null, mode: null, sendMs: null, ...(result.timing ?? {}) };
        // The visitor wrote again while the AI was thinking: that answer was dropped, so answer the whole burst now.
        rerun = result.done === "skipped" && result.reason === "newer_message";
        outcome = result.done === "answered" ? "answered" : result.done === "handed_over" ? "handed_over" : `skipped:${result.reason}`;
      } catch (err) {
        // Never the visitor's words: ids and the error only.
        logger.warn({ conversationId: key, err: err instanceof Error ? err.message : String(err) }, "AI reply failed (the visitor gets the sorry-for-the-wait reply)");
        outcome = "failed:error";
      }
      const failure = result ? aiFailedReason(result) : "error";
      if (failure) {
        outcome = `failed:${failure}`;
        try {
          const sent = await opts.onAiFailed?.(ev, failure);
          if (sent && sent.sendMs !== null) timing.sendMs = sent.sendMs;
        } catch (err) {
          logger.warn({ conversationId: key, err: err instanceof Error ? err.message : String(err) }, "AI failure handling threw (non-fatal)");
        }
      }
    } finally {
      running.delete(key);
      const now = Date.now();
      logger.info(
        {
          conversationId: key,
          debounceMs: startedAt - scheduledAt,
          searchMs: timing.searchMs,
          mode: timing.mode,
          outcome,
          sendMs: timing.sendMs,
          totalMs: now - scheduledAt,
          // webhookLagMs: Chatwoot created the message -> our server got the webhook. endToEndMs: created -> this reply finished sending.
          webhookLagMs: lagMs(ev.createdAtMs, ev.receivedAt),
          endToEndMs: lagMs(ev.createdAtMs, now),
        },
        "AI reply timing"
      );
    }
    const queued = again.get(key);
    again.delete(key);
    if (rerun || queued) schedule(queued ?? ev);
  }

  function schedule(ev: AiReplyRequest, debounceMs?: number): void {
    const key = ev.conversationId;
    const existing = timers.get(key);
    if (existing) clearTimeout(existing);
    const scheduledAt = Date.now();
    timers.set(
      key,
      setTimeout(() => {
        timers.delete(key);
        void execute(ev, scheduledAt);
      }, debounceMs ?? delay)
    );
  }

  return { schedule, pending: () => timers.size, running: () => running.size, has: (conversationId: string) => timers.has(conversationId) || running.has(conversationId) || again.has(conversationId) };
}

const shared = createAiReplyScheduler({
  run: (ev) => runAiReply(ev, realAiReplyDeps()),
  onAiFailed: (ev, reason) => handleAiFailure(ev, realFailureDeps, reason),
});

/** Ask for an AI reply to this chat. Returns at once; the reply is sent after the quiet period. Never throws. */
export function scheduleAiReply(ev: AiReplyRequest, opts?: { debounceMs?: number }): void {
  shared.schedule(ev, opts?.debounceMs);
}

/** Is a reply for this chat already waiting or running in this process? (The restart-recovery sweeper skips those.) */
export function aiReplyPending(conversationId: string): boolean {
  return shared.has(conversationId);
}
