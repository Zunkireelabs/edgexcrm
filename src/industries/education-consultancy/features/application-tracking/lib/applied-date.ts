/**
 * EDGEX-233: the Applied date is filled in by the server, not typed. The first time an application reaches the
 * pipeline's submit stage (or any stage after it) and has no applied_date yet, it becomes today (tenant timezone).
 * Never overwritten, never set by landing on a finished (terminal) stage. Pure and server-safe: no React imports.
 */

export interface AppliedStageLike {
  slug?: string | null;
  name: string;
  position: number;
  is_terminal?: boolean | null;
  terminal_type?: string | null;
  is_submit_stage?: boolean | null;
}

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase().replace(/[-\s]+/g, "_");
/** Fallback names for a pipeline with no stage marked is_submit_stage. */
const SUBMIT_NAMES = new Set(["application_submitted", "submitted", "applied"]);

function isFinished(s: AppliedStageLike): boolean {
  return s.is_terminal === true || s.terminal_type != null;
}

/** Position of the pipeline's submit stage: the marked one, else the first stage named submitted/applied. null = none. */
export function submitStagePosition(pipelineStages: AppliedStageLike[]): number | null {
  const marked = pipelineStages.filter((s) => s.is_submit_stage === true).map((s) => s.position);
  if (marked.length > 0) return Math.min(...marked);
  const named = pipelineStages.filter((s) => SUBMIT_NAMES.has(norm(s.slug)) || SUBMIT_NAMES.has(norm(s.name))).map((s) => s.position);
  return named.length > 0 ? Math.min(...named) : null;
}

/**
 * The applied_date a stage move (or a create at that stage) should set: today's date, or undefined = leave it alone.
 * `existing` is the date already stored; any non-empty value is kept.
 */
export function appliedDateForStage(
  stage: AppliedStageLike | null | undefined,
  pipelineStages: AppliedStageLike[],
  existing: string | null | undefined,
  today: string,
): string | undefined {
  if (existing) return undefined;
  if (!stage || isFinished(stage)) return undefined;
  const submitPos = submitStagePosition(pipelineStages);
  if (submitPos === null) return undefined;
  return stage.position >= submitPos ? today : undefined;
}

/** YYYY-MM-DD of `now` in the given IANA timezone. */
export function todayInTz(tz: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}
