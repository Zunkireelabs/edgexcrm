// The Leads board's "No status" column (EDGEX-216 step C): leads in this list whose `status` is not one of the list's
// stage slugs — including NULL / empty, because the registry's status `is_none_of` is NULL-inclusive
// (registry/leads.ts compileStatus: `or(status.is.null, status.not.in.(...))`). It is the SAME filter tree machinery the
// rest of the page uses, so the count and the cards always agree with the list for the same filters.
import { decodeFilterTree, encodeFilterTree, MAX_ENCODED_LEN } from "@/lib/filters/serialize";
import { EMPTY_TREE, type FilterTree } from "@/lib/filters/types";
import type { PipelineStage } from "@/types/database";

export const NO_STATUS_COLUMN_ID = "__no_status__";
const MAX_GROUPS = 5; // mirrors filters/schema.ts — a tree already at the limit can't take another AND clause

/**
 * The `f` param for the No-status column: AND(the page's own tree, status is_none_of [every stage slug]).
 * The page tree is kept exactly as-is and the new condition goes in its own leaf group, which the compiler ANDs with
 * everything else — so it is correct whatever the page tree's own AND/OR is. Returns null when it can't be built
 * (no stage slugs, no room for another group, too long): the column is then simply not offered.
 */
export function noStatusFilterParam(pageF: string | null | undefined, stageSlugs: string[]): string | null {
  if (stageSlugs.length === 0) return null;
  const cond = { id: "no-status", field: "status", op: "is_none_of" as const, value: stageSlugs };
  let page: FilterTree = EMPTY_TREE;
  if (pageF) {
    const decoded = decodeFilterTree(pageF);
    if (!decoded.ok) return null; // never silently drop the page's own filters
    page = decoded.tree;
  }
  const next: FilterTree =
    page.conditions.length === 0 && (page.groups ?? []).length === 0
      ? { conjunction: "and", conditions: [cond] }
      : (page.groups ?? []).length >= MAX_GROUPS
        ? page
        : { ...page, groups: [...(page.groups ?? []), { conjunction: "and", conditions: [cond] }] };
  if (next === page) return null;
  const encoded = encodeFilterTree(next);
  return encoded.length > MAX_ENCODED_LEN ? null : encoded;
}

/** The pseudo stage the board renders for it — muted amber, never a real pipeline stage. */
export function noStatusStage(): PipelineStage {
  return {
    id: NO_STATUS_COLUMN_ID,
    tenant_id: "",
    pipeline_id: "",
    name: "No status",
    slug: NO_STATUS_COLUMN_ID,
    position: -1,
    color: "#a1a1aa",
    is_default: false,
    is_terminal: false,
    terminal_type: null,
    created_at: "",
    updated_at: "",
  } as PipelineStage;
}

export type DropDecision = "refuse" | "noop" | "save-status" | "save-stage";

/**
 * What a card drop on the board does. Dropping INTO "No status" is refused (there is no "clear status" action).
 * A lead leaving "No status" is always saved by STATUS, even if its stage_id already equals the target's, because
 * its status is what did not match. Everything else is the board's original rule: same stage = nothing to save.
 */
export function decideDrop(o: { targetCol: string; fromCol: string | null; leadStageId: string | null | undefined }): DropDecision {
  if (o.targetCol === NO_STATUS_COLUMN_ID) return "refuse";
  if (o.fromCol === NO_STATUS_COLUMN_ID) return "save-status";
  return o.leadStageId === o.targetCol ? "noop" : "save-stage";
}
