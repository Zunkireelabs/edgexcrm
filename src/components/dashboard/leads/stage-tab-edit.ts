// The stage-tab rule behind every filter edit while a ?list= tab is locked (leads-table handleAdvancedFilterChange).
import { newConditionId } from "@/components/filters/condition-defaults";
import type { FilterCondition, FilterTree } from "@/lib/filters/types";

/** Id of the chip that mirrors the locked tab; it never reaches `?f=` while the tree still means "this one tab". */
export const SYNTHETIC_STAGE_ID = "synthetic-stage";

function matchesList(cond: FilterCondition | undefined, listId: string): boolean {
  if (!cond) return false;
  if (cond.op === "is") return cond.value === listId;
  if (cond.op === "is_any_of" && Array.isArray(cond.value)) return cond.value.length === 1 && cond.value[0] === listId;
  return false;
}

/**
 * Still exactly the tab → stay (the synthetic chip is dropped from the tree). Anything else (× on the stage chip, a
 * different stage, a second stage) → leave the tab for All leads, carrying every condition; the synthetic one gets a
 * real id. Leaving must be a router navigation, because the server page reads `list` (EDGEX-259).
 */
export function stageTabEdit(next: FilterTree, activeListId: string): { tree: FilterTree; leaveTab: boolean } {
  const stage = next.conditions.filter((c) => c.field === "stage");
  if (stage.length === 1 && matchesList(stage[0], activeListId)) {
    return { tree: { ...next, conditions: next.conditions.filter((c) => c.id !== SYNTHETIC_STAGE_ID) }, leaveTab: false };
  }
  return {
    tree: { ...next, conditions: next.conditions.map((c) => (c.id === SYNTHETIC_STAGE_ID ? { ...c, id: newConditionId() } : c)) },
    leaveTab: true,
  };
}
