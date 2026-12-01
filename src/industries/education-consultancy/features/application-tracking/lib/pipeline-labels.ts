/**
 * Screen wording for pipelines (EDGEX-183 follow-up). DISPLAY ONLY: the stored pipeline name and the
 * is_default rule are untouched, and the settings modal keeps editing the real name.
 */
export const DEFAULT_PIPELINE_LABEL = "Default (other countries)";
export const DEFAULT_PIPELINE_SHORT_LABEL = "Default";

export const PIPELINE_RULE_HINT = "An application uses the pipeline of its first country. Countries without a pipeline use Default.";

export function pipelineDisplayName(p: { name: string; is_default: boolean }): string {
  return p.is_default ? DEFAULT_PIPELINE_LABEL : p.name;
}

/**
 * Total across all pipelines = the sum of the per-pipeline placement counts (the same numbers the rows
 * show). Apps with no pipeline are already counted inside Default's number, so noPipelineCount is NOT added.
 */
export function totalAcrossPipelines(
  pipelines: { id: string }[],
  counts: Record<string, number> | Map<string, number>,
): number {
  return pipelines.reduce((n, p) => n + ((counts instanceof Map ? counts.get(p.id) : counts[p.id]) ?? 0), 0);
}
