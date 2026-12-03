// The labels of the tappable cards (chips, tiles, choice options) EdgeX last sent to each chat, kept in this process's memory.
// A visitor tap arrives as ordinary text equal to one of those labels; that exact case needs no "quiet period" (nobody is still typing),
// so the AI run starts at once. Anything else keeps the normal debounce. No database read: the same server process sends the cards and
// receives the webhook. After a restart the memory is empty and every message simply keeps the normal quiet period (safe, only slower).

import type { ZkBlock } from "./blocks";

const TTL_MS = 30 * 60_000;
const MAX_CHATS = 2000;
const last = new Map<string, { labels: Set<string>; at: number }>();

/** Trim, lower-case, drop punctuation and repeated spaces: "Find the right country!" equals "find the right country". */
export function normalizeTapLabel(text: string): string {
  return text.normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ").replace(/\s+/g, " ").trim();
}

export function tapLabelsOf(blocks: readonly ZkBlock[] | undefined): string[] {
  const out: string[] = [];
  for (const b of blocks ?? []) {
    if (b.type === "quick_chips") for (const c of b.chips) out.push(c.label);
    else if (b.type === "journey_cards") for (const t of b.tiles) out.push(t.title);
    else if (b.type === "choice_cards") for (const o of b.options) out.push(o.label);
  }
  return out;
}

/** Called after EdgeX sends an AI message: replaces what the chat's newest cards offered (a message without cards clears it). */
export function rememberTapLabels(conversationId: string, blocks: readonly ZkBlock[] | undefined, now = Date.now()): void {
  const labels = new Set(tapLabelsOf(blocks).map(normalizeTapLabel).filter(Boolean));
  if (labels.size === 0) {
    last.delete(conversationId);
    return;
  }
  last.delete(conversationId);
  last.set(conversationId, { labels, at: now });
  while (last.size > MAX_CHATS) last.delete(last.keys().next().value as string);
}

/** Is this visitor text exactly a label of the cards in the chat's newest AI message? */
export function isTapOfLastCards(conversationId: string, text: string | null | undefined, now = Date.now()): boolean {
  const entry = last.get(conversationId);
  if (!entry || !text) return false;
  if (now - entry.at > TTL_MS) {
    last.delete(conversationId);
    return false;
  }
  const n = normalizeTapLabel(text);
  return n.length > 0 && entry.labels.has(n);
}

/** Test helper. */
export function clearTapLabels(): void {
  last.clear();
}
