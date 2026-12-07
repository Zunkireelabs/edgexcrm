"use client";

import { useRouter, usePathname, useSearchParams } from "next/navigation";
import { DATE_RANGE_PRESETS, isDateRangePresetKey } from "../lib/date-range-presets";
import { DateRangePresets } from "@/components/ui/date-range-presets";

/**
 * "From date to now" preset filter for the insights dashboard — the RPC has no
 * p_created_before yet, so a bounded from/to range isn't possible here (see
 * AggregateScope.createdAfter). Reads/writes the `?from=` search param; the page
 * (a Server Component) re-renders with the new range on navigation.
 */
export function DateRangeFilter() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const rawFrom = searchParams.get("from") ?? "all";
  const activeKey = isDateRangePresetKey(rawFrom) ? rawFrom : "all";

  function handleSelect(key: string) {
    const params = new URLSearchParams(searchParams.toString());
    if (key === "all") params.delete("from");
    else params.set("from", key);
    const qs = params.toString();
    router.push(qs ? `${pathname}?${qs}` : pathname);
  }

  return (
    <DateRangePresets options={DATE_RANGE_PRESETS.map((p) => ({ value: p.key, label: p.label }))} value={activeKey} onValueChange={handleSelect} />
  );
}
