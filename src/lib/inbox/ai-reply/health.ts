// Health check for the Admizz website chat's AI, for an external monitor (UptimeRobot): does a real "hello" to the Admizz AI come back
// in time? Public on purpose (a monitor has no session) and low-information: only { ok, ms } and a reason code, never an answer or error text.
// Abuse protection: at most ONE real search call per 60 s (and never two at once); in between the last result is returned.

import { aiReplyEnv } from "./config";
import { askSearch, isSearchTimeout, type AskInput, type SearchAnswer } from "./search-client";

export const HEALTH_SITE_ID = "admizz-test";
export const HEALTH_QUESTION = "hello";
export const HEALTH_TIMEOUT_MS = 5_000;
export const HEALTH_MIN_INTERVAL_MS = 60_000;
const HEALTH_SESSION_ID = "edgex-health-check";

export type HealthReason = "not_configured" | "timeout" | "error" | "empty_answer";
export interface HealthResult {
  ok: boolean;
  ms: number;
  reason?: HealthReason;
}

export interface HealthOptions {
  ask?: (input: AskInput) => Promise<SearchAnswer>;
  env?: () => { url: string; key: string } | null;
  now?: () => number;
  minIntervalMs?: number;
}

export function createAiChatHealth(opts: HealthOptions = {}) {
  const ask = opts.ask ?? askSearch;
  const getEnv = opts.env ?? (() => aiReplyEnv());
  const now = opts.now ?? Date.now;
  const minInterval = opts.minIntervalMs ?? HEALTH_MIN_INTERVAL_MS;
  let cached: { at: number; result: HealthResult } | null = null;
  let inflight: Promise<HealthResult> | null = null;

  async function probe(): Promise<HealthResult> {
    const env = getEnv();
    if (!env) return { ok: false, ms: 0, reason: "not_configured" };
    const start = now();
    try {
      const answer = await ask({ url: env.url, key: env.key, siteId: HEALTH_SITE_ID, sessionId: HEALTH_SESSION_ID, question: HEALTH_QUESTION, timeoutMs: HEALTH_TIMEOUT_MS });
      const ms = now() - start;
      return answer.answer.trim() ? { ok: true, ms } : { ok: false, ms, reason: "empty_answer" };
    } catch (err) {
      return { ok: false, ms: now() - start, reason: isSearchTimeout(err) ? "timeout" : "error" };
    }
  }

  /** The result of a real call made within the last minute, or a fresh call (shared by concurrent requests). */
  async function check(): Promise<HealthResult> {
    if (cached && now() - cached.at < minInterval) return cached.result;
    if (inflight) return inflight;
    inflight = probe()
      .then((result) => {
        cached = { at: now(), result };
        return result;
      })
      .finally(() => {
        inflight = null;
      });
    return inflight;
  }

  return { check };
}

/** One per server process: the 1-call-per-minute limit is per process (this server is a single process). */
export const aiChatHealth = createAiChatHealth();
