// EDGEX-218: bucket the Open Inbox list by what needs doing. Pure (no network, no database), so it runs in the browser
// and is unit-tested on its own. Uses the same claim rules and needs-human check as the status tags on each row.

import { ownerOf, requiresClaim } from "./claim-rules";
import { readNeedsHuman } from "./ai-reply/config";

type Row = Record<string, unknown>;

export type ConversationGroupKey = "needs_you" | "yours" | "teammates" | "ai" | "other";

export interface ConversationGroup<T extends Row = Row> {
  key: ConversationGroupKey;
  title: string;
  rows: T[];
}

const GROUPS: { key: ConversationGroupKey; title: string }[] = [
  { key: "needs_you", title: "Needs you" },
  { key: "yours", title: "You're handling" },
  { key: "teammates", title: "Teammates handling" },
  { key: "ai", title: "AI replying" },
  { key: "other", title: "Other" },
];

/** Which group one conversation belongs to. */
export function conversationGroup(row: Row, currentUserId: string): ConversationGroupKey {
  if (requiresClaim(row.provider as string | null)) {
    const owner = ownerOf({ assignee_type: row.assignee_type as string | null, assigned_to_user_id: row.assigned_to_user_id as string | null });
    if (owner === currentUserId) return "yours";
    if (owner) return "teammates";
    const needsHuman = readNeedsHuman(row.meta) !== null;
    const aiReplying = (row.ai_autonomy as string | null) === "autonomous";
    return needsHuman || !aiReplying ? "needs_you" : "ai";
  }
  const assigned = row.assigned_to_user_id as string | null;
  if (assigned === currentUserId) return "yours";
  if (assigned) return "teammates";
  return "other";
}

/**
 * The Open list in groups, in this order: Needs you, You're handling, Teammates handling, AI replying, Other.
 * Empty groups are left out. Rows keep the server's order inside each group, except that in "Needs you" the chats that
 * need a human come before the ones only waiting to be accepted.
 */
export function groupConversations<T extends Row>(rows: T[], currentUserId: string): ConversationGroup<T>[] {
  const buckets = new Map<ConversationGroupKey, T[]>(GROUPS.map((g) => [g.key, []]));
  for (const row of rows) buckets.get(conversationGroup(row, currentUserId))!.push(row);

  const needsYou = buckets.get("needs_you")!;
  const human = needsYou.filter((r) => readNeedsHuman(r.meta) !== null);
  const waiting = needsYou.filter((r) => readNeedsHuman(r.meta) === null);
  buckets.set("needs_you", [...human, ...waiting]);

  return GROUPS.map((g) => ({ ...g, rows: buckets.get(g.key)! })).filter((g) => g.rows.length > 0);
}
