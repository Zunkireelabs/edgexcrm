import type { SupabaseClient } from "@supabase/supabase-js";
import { isOwnerOrAdmin } from "@/lib/roles";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any>;

/** What the Inbox row shows for a linked lead. `null` name = no Stage the caller may see → plain "Lead". */
export interface LeadStageTag {
  name: string | null;
  slug: string | null;
  color: string | null;
}

interface StageList {
  id: string;
  name: string;
  slug: string | null;
  color: string | null;
  is_staging: boolean | null;
  is_archive: boolean | null;
}

/**
 * EDGEX-277: adds `lead_stage` to every conversation that has a `lead_id`, with two queries in total
 * (leads, lead_lists) however many chats there are. Shared by the list API and the /inbox page so the
 * first load and later refreshes cannot drift. Unlinked chats are left untouched (no tag).
 *
 * `visibleLeadIds` is the already-resolved list for a restricted caller (null = unrestricted): a lead
 * outside it, or on an admin-only Stage (staging/archive) for a non-admin, shows as plain "Lead".
 */
export async function attachLeadStages<T extends Record<string, unknown>>(
  conversations: T[],
  opts: { db: Db; tenantId: string; role: string; visibleLeadIds: string[] | null },
): Promise<(T & { lead_stage?: LeadStageTag })[]> {
  const leadIds = Array.from(new Set(conversations.map((c) => c.lead_id as string | null).filter((id): id is string => !!id)));
  if (leadIds.length === 0) return conversations;

  const [leadsRes, listsRes] = await Promise.all([
    opts.db.from("leads").select("id, list_id").eq("tenant_id", opts.tenantId).is("deleted_at", null).in("id", leadIds),
    opts.db.from("lead_lists").select("id, name, slug, color, is_staging, is_archive").eq("tenant_id", opts.tenantId),
  ]);

  const listOf = new Map<string, string | null>(
    ((leadsRes.data ?? []) as { id: string; list_id: string | null }[]).map((l) => [l.id, l.list_id]),
  );
  const lists = new Map(((listsRes.data ?? []) as StageList[]).map((l) => [l.id, l]));
  const visible = opts.visibleLeadIds ? new Set(opts.visibleLeadIds) : null;
  const isAdmin = isOwnerOrAdmin(opts.role);

  return conversations.map((c) => {
    const leadId = c.lead_id as string | null;
    if (!leadId) return c;
    const listId = visible && !visible.has(leadId) ? null : listOf.get(leadId) ?? null;
    const list = listId ? lists.get(listId) : undefined;
    const shown = list && (isAdmin || (!list.is_staging && !list.is_archive)) ? list : null;
    return { ...c, lead_stage: { name: shown?.name ?? null, slug: shown?.slug ?? null, color: shown?.color ?? null } };
  });
}
