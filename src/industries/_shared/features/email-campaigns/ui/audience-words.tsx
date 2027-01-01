"use client";

import { formatChipLabel } from "@/components/filters/chip-label";
import { useFilterOptions } from "@/components/filters/use-filter-options";
import type { FilterTree } from "@/lib/filters/types";
import { useAudienceFields } from "./blast-composer";

/** Who the campaign goes to, in the same words as the filter chips. An empty filter means everyone. */
export function AudienceWords({ tree }: { tree: FilterTree | null }) {
  const { registry, overrides, ready } = useAudienceFields();
  const { getOptions } = useFilterOptions(overrides);
  const conditions = tree?.conditions ?? [];
  const words = conditions.map((c) => {
    const field = registry[c.field];
    // Never drop one quietly: the list would look wider or narrower than it is.
    return field ? formatChipLabel(field, c, getOptions(field)) : `${c.field} (this filter is no longer available)`;
  });
  return (
    <p className="text-xs text-muted-foreground">
      Audience: {conditions.length === 0 ? "All leads" : ready ? words.join(tree?.conjunction === "or" ? " or " : " · ") : "Loading…"}
    </p>
  );
}
