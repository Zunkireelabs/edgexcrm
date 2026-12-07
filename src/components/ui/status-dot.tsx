import * as React from "react"

import { cn } from "@/lib/utils"

/**
 * EDGEX-211: the ONE look for an on/off or lifecycle status ("Active", "draft", "sent", "Absent", "Staging"):
 * a small coloured dot + text in a soft pill, the Forms list's "● Active". Pick the tone by meaning:
 * success = active / sent / present, neutral = draft / inactive / not marked, warning = in progress / staging,
 * danger = failed / cancelled / absent, info = scheduled / queued.
 * Not for stages (use StatusBadge), counts or labels like "Required" (use Badge).
 */
export type StatusDotTone = "success" | "neutral" | "warning" | "danger" | "info"

const TONES: Record<StatusDotTone, { pill: string; dot: string }> = {
  success: { pill: "bg-green-50 text-green-700", dot: "bg-green-500" },
  neutral: { pill: "bg-gray-100 text-gray-500", dot: "bg-gray-400" },
  warning: { pill: "bg-amber-50 text-amber-700", dot: "bg-amber-500" },
  danger: { pill: "bg-red-50 text-red-700", dot: "bg-red-500" },
  info: { pill: "bg-blue-50 text-blue-700", dot: "bg-blue-500" },
}

function StatusDot({
  tone = "neutral",
  className,
  children,
  ...props
}: React.ComponentProps<"span"> & { tone?: StatusDotTone }) {
  const t = TONES[tone]
  return (
    <span
      data-slot="status-dot"
      data-look="v2"
      data-tone={tone}
      className={cn("inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-1.5 py-0.5 text-[11px] font-medium", t.pill, className)}
      {...props}
    >
      <span aria-hidden className={cn("size-1.5 rounded-full", t.dot)} />
      {children}
    </span>
  )
}

export { StatusDot, TONES as STATUS_DOT_TONES }
