"use client";

import { TrophyIcon, XCircleIcon, CircleNotchIcon } from "@/components/icons";
import type { ApplicationStage } from "@/types/database";
import { formatDate } from "@/lib/date";

interface StageStepperHorizontalProps {
  stages: ApplicationStage[];
  currentStageId: string;
  canManage: boolean;
  /**
   * EDGEX-216 item 4: a click asks the page's one stage-move path (hooks/use-stage-move) to move there; that path owns
   * the request, the "Move to X?" check and the Undo toast. The bar no longer sends its own request.
   */
  onRequestMove: (stage: ApplicationStage) => void;
  /** Stage id a move is running for: shows the spinner and locks the bar. */
  movingTo?: string | null;
  /** stage id -> ISO date the application reached that stage (lib/stage-dates.ts). Optional: no date = tick + name only. */
  stageDates?: Record<string, string>;
}

function formatReached(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/** The short line under a completed step ("Nov 5"); the year only when it is not this year. The full date is the line's tooltip. */
function formatReachedShort(iso: string): string {
  return formatDate(iso);
}

// Chevron clip paths (12px points): first has a flat left edge, last a flat right edge, a lone one is a plain box.
// EDGEX-191: the chevrons SHARE the bar's width (min-w-0, flex-1 basis-0) so 11 stages fit without sideways scrolling;
// names wrap to two lines, then truncate (the full name is in the button's title). Below 900px the bar is too narrow for
// 11 names, so it uses the compact mode (current stage name only + "stage N of M" line) that phones already had.
const CHEVRON =
  "relative -mr-2 flex h-10 min-w-0 flex-1 basis-0 items-center justify-center px-2.5 pl-4 text-center text-[11px] font-medium leading-[1.1] min-[1280px]:text-[12px] outline-none transition-[filter] [clip-path:polygon(0_0,calc(100%-12px)_0,100%_50%,calc(100%-12px)_100%,0_100%,12px_50%)] first:pl-2.5 first:[clip-path:polygon(0_0,calc(100%-12px)_0,100%_50%,calc(100%-12px)_100%,0_100%)] last:mr-0 last:pr-2.5 last:[clip-path:polygon(0_0,100%_0,100%_100%,0_100%,12px_50%)] first:last:[clip-path:none] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#266df0] max-[899px]:h-11 max-[899px]:min-w-0 max-[899px]:px-1 max-[899px]:pl-3";

export function StageStepperHorizontal({
  stages,
  currentStageId,
  canManage,
  onRequestMove,
  movingTo = null,
  stageDates,
}: StageStepperHorizontalProps) {
  const advancingTo = movingTo;
  const currentStage = stages.find((s) => s.id === currentStageId);
  // EDGEX-216 item 5: the bar is the path only. Ended (lost) stages such as Rejected / Withdrawn are exits: they are in
  // the ⌄ stage menu, and an ended application shows an "Ended: <stage>" pill after the bar instead.
  const path = stages.filter((s) => s.terminal_type !== "lost");
  const ended = currentStage?.terminal_type === "lost" ? currentStage : null;
  const currentPosition = currentStage?.position ?? 0;
  // When ended: the path is drawn as reached up to the last stage it has a reached date for (none without dates).
  const lastReached = ended ? path.reduce((last, s, i) => (stageDates?.[s.id] ? i : last), -1) : -1;

  function handleStageClick(stage: ApplicationStage) {
    if (!canManage || stage.id === currentStageId || advancingTo) return;
    onRequestMove(stage);
  }

  const currentIndex = path.findIndex((s) => s.id === currentStageId);

  return (
    <div>
      {canManage && (
        <p className="m-0 mb-1.5 text-[12px] leading-4 text-[#6b6f76] max-[899px]:hidden" data-testid="stage-bar-hint">
          Click any stage to move this application there
        </p>
      )}
      <div className="flex w-full items-center">
      <div role="group" aria-label="Application stage" className="relative flex min-w-0 flex-1 overflow-hidden">
        {path.map((stage, i) => {
          const isPast = ended ? i <= lastReached : stage.position < currentPosition;
          const isCurrent = stage.id === currentStageId;
          const isLoading = advancingTo === stage.id;
          const isClickable = canManage && !isCurrent && !advancingTo;
          const isTerminalWon = stage.terminal_type === "won";

          const tone = isCurrent
            ? isTerminalWon
              ? "bg-[#1e7b34] font-semibold text-white"
              : "bg-[#141414] font-semibold text-white"
            : isPast
            ? "bg-[#dcdcdc] text-[#5a5d63]"
            : "bg-[#efeff1] text-[#8a8d93]";

          return (
            <button
              key={stage.id}
              type="button"
              disabled={!isClickable}
              aria-current={isCurrent ? "step" : undefined}
              onClick={() => handleStageClick(stage)}
              title={isClickable ? `Move to ${stage.name}` : stage.name}
              className={[
                CHEVRON,
                "group/stage",
                tone,
                isCurrent ? "flex-[1.7] max-[899px]:flex-[3]" : "",
                isClickable ? "cursor-pointer hover:brightness-95" : "cursor-default",
              ]
                .filter(Boolean)
                .join(" ")}
            >
              <span className="flex min-w-0 flex-col items-center">
                <span className={`line-clamp-2 break-words ${isCurrent ? "" : "max-[899px]:sr-only"}`}>
                  {isCurrent && isTerminalWon && <TrophyIcon className="mr-1 inline h-3 w-3 align-[-1px]" aria-hidden />}
                  {stage.name}
                </span>
                {isCurrent && (
                  <small className="flex items-center gap-1 text-[9px] font-medium leading-tight opacity-80 max-[899px]:hidden">
                    {isLoading ? <CircleNotchIcon className="h-3 w-3 animate-spin" aria-hidden /> : "You are here"}
                  </small>
                )}
                {!isCurrent && isLoading && <CircleNotchIcon className="mt-0.5 h-3 w-3 animate-spin" aria-hidden />}
                {isClickable && (
                  <small aria-hidden data-testid="stage-move-here" className="hidden text-[9px] font-semibold leading-tight group-hover/stage:block group-focus-visible/stage:block max-[899px]:!hidden">
                    Move here
                  </small>
                )}
                {isPast && !isCurrent && stageDates?.[stage.id] && (
                  <small data-testid="stage-reached" title={`Reached ${formatReached(stageDates[stage.id])}`} className="text-[9px] font-medium leading-tight opacity-80 max-[899px]:hidden">
                    {formatReachedShort(stageDates[stage.id])}
                  </small>
                )}
                {isTerminalWon && (
                  <em className={`text-[9px] font-semibold leading-tight not-italic max-[899px]:hidden ${isCurrent ? "text-white" : "text-[#1e7b34]"}`}>Enrolled</em>
                )}
              </span>
            </button>
          );
        })}
      </div>
      {ended && (
        <span
          data-testid="stage-ended-pill"
          className="ml-2.5 inline-flex flex-none items-center gap-1 rounded-[8px] border border-[#fecaca] bg-[#fef2f2] px-2.5 py-[7px] text-[12px] font-semibold leading-4 text-[#b91c1c]"
        >
          <XCircleIcon className="h-3 w-3" aria-hidden />
          Ended: {ended.name}
        </span>
      )}
      </div>

      {/* Phone: only the current name is on the bar, so say where we are. */}
      {currentStage && !ended && (
        <p className="mt-2 hidden text-xs text-[#6b6f76] max-[899px]:block" data-testid="stage-position">
          <b className="font-semibold text-[#101112]">{currentStage.name}</b> · stage {currentIndex + 1} of {path.length}
        </p>
      )}
    </div>
  );
}
