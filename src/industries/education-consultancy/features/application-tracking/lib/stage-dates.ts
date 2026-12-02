import type { LeadActivity } from "@/lib/supabase/queries";

/**
 * stage id -> ISO date the application last moved INTO that stage, from its audit history.
 * Source: "application.stage_changed" rows (api/v1/applications/[id]/route.ts) store the new stage in
 * changes.patch.new.stage_id; created_at is when the move happened. The latest row per stage wins.
 * The stage an application was created in has no such row ("application.created" carries no stage), so it gets
 * no date. Malformed rows and unparseable dates are skipped; nothing is ever guessed.
 */
export function stageReachedDates(timeline: LeadActivity[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const a of timeline) {
    if (!a || a.action !== "application.stage_changed") continue;
    const patch = (a.changes as { patch?: { new?: { stage_id?: unknown } } } | null | undefined)?.patch;
    const stageId = patch?.new?.stage_id;
    if (typeof stageId !== "string" || stageId === "") continue;
    if (typeof a.created_at !== "string" || Number.isNaN(Date.parse(a.created_at))) continue;
    const prev = out[stageId];
    if (!prev || Date.parse(a.created_at) > Date.parse(prev)) out[stageId] = a.created_at;
  }
  return out;
}
