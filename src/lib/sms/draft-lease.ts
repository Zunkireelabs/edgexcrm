// One send at a time per draft. `started_at` on a DRAFT is a short lease: sending, scheduling and deleting take it, and
// editing is refused while it is held. It expires, so a crashed request cannot lock a campaign for good.
import type { ScopedClient } from "@/lib/supabase/scoped";

// A send prepares at most 20,000 rows in chunks of 200, a matter of minutes. The send route also stops writing rows a
// minute before this runs out, so an expired holder can never write next to the new one.
export const DRAFT_LEASE_MS = 15 * 60 * 1000;

export const BUSY_MESSAGE = "This campaign is being sent or has just changed. Wait a few minutes, then reload and try again.";

/** PostgREST `.or()` filter: nobody holds the draft. */
export const leaseFree = () => `started_at.is.null,started_at.lt.${new Date(Date.now() - DRAFT_LEASE_MS).toISOString()}`;

/** Takes the lease. `row` is null when the campaign is no longer a free draft; it holds the text and audience as of now. */
export async function takeDraftLease(db: ScopedClient, id: string) {
  const stamp = new Date().toISOString();
  const { data, error } = await db
    .from("sms_blasts")
    .update({ started_at: stamp })
    .eq("id", id)
    .eq("status", "draft")
    .is("deleted_at", null)
    .or(leaseFree())
    .select("id, body, audience_filter")
    .maybeSingle();
  return { stamp, row: data as unknown as { id: string; body: string; audience_filter: unknown } | null, error };
}

/** Gives the lease back, only if it is still ours. A no-op once the campaign has left draft. */
export async function releaseDraftLease(db: ScopedClient, id: string, stamp: string) {
  return db.from("sms_blasts").update({ started_at: null }).eq("id", id).eq("status", "draft").eq("started_at", stamp);
}

/** What the ledger says is held for this campaign. Throws on a failed read: that must never look like "nothing". */
export async function readHold(db: ScopedClient, id: string): Promise<{ held: number | null; settled: boolean }> {
  const { data, error } = await db.from("sms_credit_ledger").select("reason, delta").eq("ref_type", "sms_blast").eq("ref_id", id).in("reason", ["reserve", "settle"]);
  if (error) throw new Error(`readHold: ${error.message}`);
  const rows = (data ?? []) as unknown as { reason: string; delta: number }[];
  const reserve = rows.find((r) => r.reason === "reserve");
  return { held: reserve ? -reserve.delta : null, settled: rows.some((r) => r.reason === "settle") };
}
