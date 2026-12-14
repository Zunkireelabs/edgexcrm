/**
 * EDGEX-230: server-side offer_type rules. Offer type is no longer shown or set anywhere in the UI, but the stored
 * value is kept in step with the stage (the AI assistant tools still read it). Pure and server-safe: no React imports.
 */

export type OfferType = "conditional" | "unconditional";

export interface OfferStageLike {
  id?: string;
  slug?: string | null;
  name: string;
  position: number;
  terminal_type?: "won" | "lost" | string | null;
  is_terminal?: boolean | null;
  pipeline_id?: string | null;
}

function isFinished(stage: OfferStageLike): boolean {
  return stage.is_terminal === true || stage.terminal_type != null;
}

/** Which offer a stage stands for: slug first (conditional_offer / unconditional_offer), then the name. */
export function offerKindOfStage(stage: Pick<OfferStageLike, "slug" | "name"> | null | undefined): OfferType | null {
  if (!stage) return null;
  const slug = (stage.slug ?? "").trim().toLowerCase().replace(/[-\s]+/g, "_"); // conditional-offer = conditional_offer
  if (slug === "conditional_offer") return "conditional";
  if (slug === "unconditional_offer") return "unconditional";
  const name = (stage.name ?? "").trim().toLowerCase();
  if (name === "conditional offer") return "conditional";
  if (name === "unconditional offer") return "unconditional";
  return null;
}

/** The stages of the stage's own pipeline (a flat list may carry several pipelines). */
function peersOf<S extends OfferStageLike>(stage: OfferStageLike, pipelineStages: S[]): S[] {
  if (!stage.pipeline_id) return pipelineStages;
  return pipelineStages.filter((s) => !s.pipeline_id || s.pipeline_id === stage.pipeline_id);
}

/** Lowest position among the pipeline's offer stages, or null when the pipeline has none. */
export function firstOfferPosition(pipelineStages: OfferStageLike[]): number | null {
  let min: number | null = null;
  for (const s of pipelineStages) {
    if (offerKindOfStage(s) && (min === null || s.position < min)) min = s.position;
  }
  return min;
}

/** True for a non-finished stage that sits before the first offer stage of its pipeline (Applied, Shortlisted...). */
export function isBeforeOfferStages(stage: OfferStageLike | null | undefined, pipelineStages: OfferStageLike[]): boolean {
  if (!stage || isFinished(stage)) return false;
  const first = firstOfferPosition(peersOf(stage, pipelineStages));
  return first !== null && stage.position < first;
}

/**
 * What a stage move should do to offer_type (Part 2, server). `undefined` = leave it unchanged.
 * Offer stage -> that kind; before the offers -> null; after the offers / finished / no offer stages -> unchanged.
 */
export function offerTypeForStageMove(
  newStage: OfferStageLike | null | undefined,
  pipelineStages: OfferStageLike[],
): OfferType | null | undefined {
  const kind = offerKindOfStage(newStage);
  if (kind) return kind;
  if (isBeforeOfferStages(newStage, pipelineStages)) return null;
  return undefined;
}
