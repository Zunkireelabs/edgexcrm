import type { ScopedClient } from "@/lib/supabase/scoped";

type MentionableLead = { id: string; assigned_to: string | null; branch_id: string | null };

/**
 * Who may be @mentioned in a note on this lead — and so who a mention notifies:
 * the lead's branch members (all tenant members when the lead has no branch),
 * plus its current assignee(s) and its collaborators, even from other branches.
 * Assignees/collaborators are only kept while they are still tenant members.
 * One list for both the @ dropdown and the server-side check, so
 * "in the list" always means "gets notified".
 */
export async function getMentionableUserIds(db: ScopedClient, lead: MentionableLead): Promise<string[]> {
  let branchQuery = db.from("tenant_users").select("user_id");
  if (lead.branch_id) branchQuery = branchQuery.eq("branch_id", lead.branch_id);

  const [{ data: branchRows }, { data: rosterRows }, { data: collabRows }] = await Promise.all([
    branchQuery,
    db.from("lead_branches").select("assigned_to").eq("lead_id", lead.id),
    db.from("lead_collaborators").select("user_id").eq("lead_id", lead.id),
  ]);

  const ids = new Set(((branchRows ?? []) as unknown as { user_id: string }[]).map((r) => r.user_id));
  const extra = [
    lead.assigned_to,
    ...((rosterRows ?? []) as unknown as { assigned_to: string | null }[]).map((r) => r.assigned_to),
    ...((collabRows ?? []) as unknown as { user_id: string }[]).map((r) => r.user_id),
  ].filter((id): id is string => !!id && !ids.has(id));

  if (extra.length > 0) {
    const { data: memberRows } = await db.from("tenant_users").select("user_id").in("user_id", [...new Set(extra)]);
    for (const r of (memberRows ?? []) as unknown as { user_id: string }[]) ids.add(r.user_id);
  }

  return [...ids];
}
