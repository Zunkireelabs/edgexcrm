"use client";

import { ViewSwitch } from "@/components/ui/view-switch";

export interface DateRangePresetItem { value: string; label?: string }

/** The one wording for preset date ranges (sentence case). Each page passes its own option ids and keeps its own default. */
export const DATE_PRESET_LABELS: Record<string, string> = {
  today: "Today",
  yesterday: "Yesterday",
  "this-week": "This week",
  "7d": "Last 7 days",
  last7: "Last 7 days",
  "30d": "Last 30 days",
  last30: "Last 30 days",
  month: "This month",
  all: "All time",
  custom: "Custom",
};

/**
 * One date-range picker look (EDGEX-211 step 5c), built on ViewSwitch. It only draws the options and reports the id of the
 * clicked one: the ids, the default, the URL params and the Custom dates stay with the page.
 */
export function DateRangePresets({ options, value, onValueChange, "aria-label": ariaLabel = "Date range", className }: {
  options: DateRangePresetItem[]; value: string; onValueChange: (value: string) => void; "aria-label"?: string; className?: string;
}) {
  return (
    <ViewSwitch
      aria-label={ariaLabel}
      className={className}
      value={value}
      onValueChange={onValueChange}
      items={options.map((o) => ({ value: o.value, label: o.label ?? DATE_PRESET_LABELS[o.value] ?? o.value }))}
    />
  );
}
