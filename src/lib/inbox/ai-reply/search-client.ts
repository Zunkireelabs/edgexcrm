// Asks the Admizz AI (zunkiree-search) one question and reads its streamed answer.
// Server to server: the shared key goes in X-EdgeX-Key and there is deliberately no Origin header. The visitor's words are
// never logged here.

import { SEARCH_RICH_TIMEOUT_MS, SEARCH_TIMEOUT_MS, type NeedsHumanReason } from "./config";

export interface DoneEvent {
  answer: string;
  needsHuman: boolean;
  reason: NeedsHumanReason | null;
}

export interface SearchAnswer extends DoneEvent {
  /** Every `ui_block` event's block, untrusted and unshrunk (see blocks.ts). Always [] in text mode. */
  blocks: unknown[];
}

export interface AskInput {
  url: string;
  key: string;
  siteId: string;
  sessionId: string;
  question: string;
  timeoutMs?: number;
  /** Ask for the cards too (channel "edgex_rich"). Off = plain text, exactly as before. */
  rich?: boolean;
  fetchImpl?: typeof fetch;
}

/** The `done` event out of a server-sent-event body (lines such as `data: {...}`), or null when the stream never finished. */
export function parseDoneEvent(body: string): DoneEvent | null {
  let done: Record<string, unknown> | null = null;
  for (const line of body.split("\n")) {
    if (!line.startsWith("data:")) continue;
    try {
      const event = JSON.parse(line.slice(5).trim()) as Record<string, unknown>;
      if (event.type === "done") done = event;
    } catch {
      // a partial or non-JSON line: ignore it
    }
  }
  if (!done) return null;
  const reason = done.needs_human_reason === "asked_for_person" ? "asked_for_person" : done.needs_human_reason === "out_of_knowledge" ? "out_of_knowledge" : null;
  return {
    answer: typeof done.answer === "string" ? done.answer.trim() : "",
    needsHuman: done.needs_human === true,
    reason: done.needs_human === true ? (reason ?? "out_of_knowledge") : null,
  };
}

/** Every `ui_block` event's block, in order. Partial or non-JSON lines are ignored. */
export function parseBlockEvents(body: string): unknown[] {
  const blocks: unknown[] = [];
  for (const line of body.split("\n")) {
    if (!line.startsWith("data:")) continue;
    try {
      const event = JSON.parse(line.slice(5).trim()) as { type?: unknown; block?: unknown };
      if (event.type === "ui_block" && event.block && typeof event.block === "object" && !Array.isArray(event.block)) blocks.push(event.block);
    } catch {
      // a partial or non-JSON line: ignore it
    }
  }
  return blocks;
}

/** The ask ran out of time (as opposed to failing fast). Retrying the same slow search cannot win, so callers must not. */
export class SearchTimeoutError extends Error {
  constructor(public readonly timeoutMs: number) {
    super(`zunkiree-search did not answer within ${timeoutMs} ms`);
    this.name = "SearchTimeoutError";
  }
}

export function isSearchTimeout(err: unknown): boolean {
  return err instanceof SearchTimeoutError;
}

function isAbortLike(err: unknown): boolean {
  const name = (err as { name?: unknown } | null)?.name;
  return name === "TimeoutError" || name === "AbortError";
}

export async function askSearch(input: AskInput): Promise<SearchAnswer> {
  const doFetch = input.fetchImpl ?? fetch;
  const timeoutMs = input.timeoutMs ?? (input.rich ? SEARCH_RICH_TIMEOUT_MS : SEARCH_TIMEOUT_MS);
  let body: string;
  try {
    const res = await doFetch(`${input.url}/api/v1/query/stream`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-EdgeX-Key": input.key },
      body: JSON.stringify({ site_id: input.siteId, session_id: input.sessionId, question: input.question, channel: input.rich ? "edgex_rich" : "text" }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`zunkiree-search answered ${res.status}`);
    body = await res.text();     // the timeout covers reading the stream too
  } catch (err) {
    if (isAbortLike(err)) throw new SearchTimeoutError(timeoutMs);
    throw err;
  }
  const parsed = parseDoneEvent(body);
  if (!parsed) throw new Error("zunkiree-search stream ended without a final answer");
  return { ...parsed, blocks: input.rich ? parseBlockEvents(body) : [] };
}
