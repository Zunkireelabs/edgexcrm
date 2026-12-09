// EDGEX-216 item 4: the rules behind the Application page's stage change (one place for the button, the ⌄ menu,
// the Stage tile link and the stage bar). Pure functions only; the request itself lives in hooks/use-stage-move.ts.
import type { ApplicationStage } from "@/types/database";

type StageLike = Pick<ApplicationStage, "id" | "name" | "position" | "terminal_type">;

const byPosition = <T extends StageLike>(stages: T[]): T[] => [...stages].sort((a, b) => a.position - b.position);

/** The normal next step: the next NOT-ended stage after the current one. None when the current one has ended (won/lost). */
export function nextStage<T extends StageLike>(stages: T[], currentStageId: string): T | null {
  const current = stages.find((s) => s.id === currentStageId);
  if (!current || current.terminal_type) return null;
  return byPosition(stages).find((s) => !s.terminal_type && s.position > current.position) ?? null;
}

/** The stage "Revert to" goes to: the previous NOT-ended stage by position. From an ended stage it is the last NOT-ended one
 *  (where the application most likely came from). None on the first stage. */
export function prevActiveStage<T extends StageLike>(stages: T[], currentStageId: string): T | null {
  const current = stages.find((s) => s.id === currentStageId);
  if (!current) return null;
  const open = byPosition(stages).filter((s) => !s.terminal_type);
  if (current.terminal_type) return open.at(-1) ?? null;
  return [...open].reverse().find((s) => s.position < current.position) ?? null;
}

/** Which look the Move block takes (EDGEX-234): "normal" (blue next button), "last" (greyed out, no next step),
 *  "won" (a success: "<stage> · final stage") or "lost" (ended: "Ended · <stage>", can be reopened). */
export type MoveBlockKind = "normal" | "last" | "won" | "lost";
export function moveBlockKind(stages: StageLike[], currentStageId: string): MoveBlockKind {
  const current = stages.find((s) => s.id === currentStageId);
  if (current?.terminal_type === "won") return "won";
  if (current?.terminal_type === "lost") return "lost";
  return nextStage(stages, currentStageId) ? "normal" : "last";
}

/** ⌄ menu order: every stage by position, with the "lost" ended stages (Rejected, Withdrawn) moved to the bottom. Won stays in place. */
export function menuStages<T extends StageLike>(stages: T[]): { main: T[]; ended: T[] } {
  const sorted = byPosition(stages);
  return { main: sorted.filter((s) => s.terminal_type !== "lost"), ended: sorted.filter((s) => s.terminal_type === "lost") };
}

/** Why a move needs a check first (null = the normal next step, no check). */
export type ConfirmKind = "end" | "won" | "skip" | "back";

export function confirmKind(stages: StageLike[], currentStageId: string, targetId: string): ConfirmKind | null {
  const target = stages.find((s) => s.id === targetId);
  const current = stages.find((s) => s.id === currentStageId);
  if (!target || targetId === currentStageId) return null;
  if (target.terminal_type === "lost") return "end";
  if (target.terminal_type === "won") return "won";
  // Re-opening an ended application, or any step towards the start.
  if (!current || current.terminal_type || target.position < current.position) return "back";
  const open = byPosition(stages).filter((s) => !s.terminal_type);
  const steps = open.findIndex((s) => s.id === targetId) - open.findIndex((s) => s.id === currentStageId);
  return steps > 1 ? "skip" : null;
}

/** The confirm dialog's body line. */
export function confirmBody(kind: ConfirmKind, currentName: string, targetName: string): string {
  switch (kind) {
    case "end": return "This ends the application. You can move it back later.";
    case "won": return `This marks the application as ${targetName}. You can move it back later.`;
    case "skip": return `This skips from ${currentName} to ${targetName}.`;
    case "back": return `This goes back from ${currentName} to ${targetName}.`;
  }
}
