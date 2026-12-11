// EDGEX-252: the @mention picker's two pure rules (search + when the picker is open), kept here so they're testable.

export interface MentionSearchUser {
  name: string | null;
  email: string;
}

/** The label inserted for a mention: real name when known, else email. */
export function mentionLabel(u: MentionSearchUser): string {
  return u.name || u.email;
}

/**
 * Every typed word must appear in "name email" (case-insensitive). Names that start with the first word come first;
 * otherwise the API order is kept. No cap: the picker scrolls.
 */
export function matchMentionUsers<U extends MentionSearchUser>(users: U[], query: string): U[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return users;
  const hits = users.filter((u) => {
    const hay = `${u.name ?? ""} ${u.email}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
  const startsFirst = (u: U) => (u.name ?? "").toLowerCase().startsWith(words[0]);
  return [...hits.filter(startsFirst), ...hits.filter((u) => !startsFirst(u))];
}

/**
 * The active "@query" right before the cursor, or null when the picker should be closed.
 * - "@" must be at the start or after whitespace; no newline; at most 40 chars.
 * - Spaces are allowed while someone still matches every word ("@Admizz Adm" open, "@Admizz Admin please" closed).
 * - Closed on two spaces in a row, and after a finished mention: "@Label " or "@Label more text" when no longer
 *   label continues it (so "@Ram Th" stays open while "Ram Thapa" exists).
 */
export function readMentionQuery(
  value: string,
  cursor: number,
  users: MentionSearchUser[],
): { start: number; query: string } | null {
  const upto = value.slice(0, cursor);
  const at = upto.lastIndexOf("@");
  if (at < 0) return null;
  if (at > 0 && !/\s/.test(upto[at - 1])) return null;
  const query = upto.slice(at + 1);
  if (query.includes("\n") || query.length > 40) return null;
  if (!/\s/.test(query)) return { start: at, query };

  if (/\s\s/.test(query)) return null;
  const q = query.toLowerCase();
  const labels = users.map((u) => mentionLabel(u).toLowerCase());
  const continuesALabel = labels.some((l) => l.startsWith(q));
  // A finished mention: the query begins with a whole label plus a space, and no longer label continues it.
  if (!continuesALabel && labels.some((l) => q.startsWith(`${l} `))) return null;
  if (/\s$/.test(query) && labels.includes(q.trim())) return null;
  if (matchMentionUsers(users, query).length === 0) return null;
  return { start: at, query };
}
