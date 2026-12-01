import type { ApplicationStage } from "@/types/database";

/**
 * The stages one application is measured against: the stage bar, the progress % and "Move to ..." all use this.
 * `stages` holds EVERY pipeline's stages, so it must never be shown whole (same names repeat per pipeline).
 *
 *  1. The application has a pipeline → that pipeline's stages.
 *  2. It has none (e.g. created for a lead with no destination) → the pipeline its CURRENT stage belongs to.
 *  3. That can't be resolved → the tenant's default pipeline, then stages that belong to no pipeline (legacy set).
 *  4. Nothing resolves → just the current stage, so the bar still shows where the application is.
 */
export function resolvePipelineStages(
  stages: ApplicationStage[],
  appPipelineId: string | null,
  currentStageId: string,
  defaultPipelineId: string | null = null,
): ApplicationStage[] {
  const inPipeline = (id: string) => stages.filter((s) => s.pipeline_id === id);
  if (appPipelineId) {
    const own = inPipeline(appPipelineId);
    if (own.length > 0) return own;
  }
  const current = stages.find((s) => s.id === currentStageId);
  if (current?.pipeline_id) {
    const own = inPipeline(current.pipeline_id);
    if (own.length > 0) return own;
  }
  if (current && !current.pipeline_id) {
    const legacy = stages.filter((s) => !s.pipeline_id);
    if (legacy.length > 0) return legacy;
  }
  if (defaultPipelineId) {
    const def = inPipeline(defaultPipelineId);
    if (def.length > 0) return def;
  }
  const legacy = stages.filter((s) => !s.pipeline_id);
  if (legacy.length > 0) return legacy;
  return current ? [current] : [];
}
