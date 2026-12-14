import type { ScopedClient } from "@/lib/supabase/scoped";
import {
  missingForMove, REQUIREMENT_FIELDS, type RequirementItem, type RequirementStage, type RequirementValues,
} from "@/industries/education-consultancy/features/application-tracking/lib/stage-requirements";

/**
 * EDGEX-270: the server side of "still needed before this stage". `values` = the application as it WILL be (the stored row merged
 * with the same request's own changes, or the fields of a new application), so "fill the fee and move" in one request passes.
 * `fromStageId` null = a new application: it starts at the first active stage of the target's pipeline. A target with no pipeline,
 * or a move whose current stage is in another pipeline, has nothing to compare against, so no checks (never a guess).
 */
export async function missingForStageMove(
  db: ScopedClient,
  values: RequirementValues,
  fromStageId: string | null,
  /** `pipeline_id` omitted = read it from the stage (a new application only has the stage id). */
  to: { id: string; pipeline_id?: string | null },
): Promise<RequirementItem[]> {
  let pipelineId = to.pipeline_id;
  if (pipelineId === undefined) {
    const { data: row } = await db.from("application_stages").select("pipeline_id").eq("id", to.id).maybeSingle();
    pipelineId = (row as { pipeline_id: string | null } | null)?.pipeline_id ?? null;
  }
  if (!pipelineId) return [];
  const { data } = await db
    .from("application_stages")
    .select("id, slug, name, position, terminal_type, pipeline_id")
    .eq("pipeline_id", pipelineId);
  const stages = (data ?? []) as unknown as RequirementStage[];
  const from = fromStageId ?? [...stages].filter((s) => !s.terminal_type).sort((a, b) => a.position - b.position)[0]?.id;
  return from ? missingForMove(values, stages, from, to.id) : [];
}

/** The stored row with the request's own changes laid over it (only the fields the checks read). */
export function mergedRequirementValues(stored: Record<string, unknown>, body: Record<string, unknown>): RequirementValues {
  const out: RequirementValues = {};
  for (const f of REQUIREMENT_FIELDS) out[f] = body[f] !== undefined ? body[f] : stored[f];
  return out;
}
