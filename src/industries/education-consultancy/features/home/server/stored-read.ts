import type { ScopedClient } from "@/lib/supabase/scoped";
import { maskingOn } from "@/lib/inbox/contact-privacy";
import { withoutContactPoints, type ReadPoint, type ReadScope } from "../lib/orca-read";

export interface StoredRead {
  points: ReadPoint[];
  madeAt: string;
  refreshes: number;
  feedback: 1 | -1 | null;
}

/** A point built from a chat: the reply-waiting rows carry the message preview. */
const fromChat = (p: ReadPoint) => p.factIds.some((id) => id === "kind:reply_waiting" || id.startsWith("item:reply_waiting:"));

export async function loadStoredRead(db: ScopedClient, { userId, tenantId }: { userId: string; tenantId: string }, scope: ReadScope, forDate: string, inboxBlocked: boolean): Promise<StoredRead | null> {
  const { data } = await db.from("home_reads").select("points, made_at, refreshes, feedback").eq("user_id", userId).eq("scope", scope).eq("for_date", forDate).maybeSingle();
  const r = data as unknown as { points: ReadPoint[]; made_at: string; refreshes: number; feedback: number | null } | null;
  if (!r) return null;
  // EDGEX-306: the saved row is unchanged; chat points are only left out of what this person gets.
  let points = (Array.isArray(r.points) ? r.points : []).filter((p) => !inboxBlocked || !fromChat(p));
  // EDGEX-307: likewise for points that hold contact details, while masking is on.
  if (points.length && (await maskingOn(db.raw(), tenantId))) points = withoutContactPoints(points);
  return { points, madeAt: r.made_at, refreshes: r.refreshes, feedback: r.feedback === 1 || r.feedback === -1 ? r.feedback : null };
}

