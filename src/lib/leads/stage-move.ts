// EDGEX-310: does a request that names a Stage (list) actually move this lead? One rule for bulk and single updates.
export function staysInStage(
  lead: { list_id?: string | null; pipeline_id?: string | null; stage_id?: string | null },
  target: { id: string; pipeline_id: string | null; sort_order: number },
  opts: {
    /** The caller sent its own stage_id / status: that always wins. */
    explicitStage: boolean;
    /** Only for a list the client derived from the assignee's position: the lead's current list. Never goes backward. */
    autoFrom?: { sort_order: number; is_archive: boolean; is_staging: boolean | null } | null;
  },
): boolean {
  if (opts.explicitStage) return false;
  // Same list: leave it, unless its status doesn't belong to that list's pipeline (repair).
  if (lead.list_id === target.id) return !!lead.stage_id && (!target.pipeline_id || lead.pipeline_id === target.pipeline_id);
  const from = opts.autoFrom;
  return !!from && !from.is_archive && !from.is_staging && from.sort_order > target.sort_order;
}
