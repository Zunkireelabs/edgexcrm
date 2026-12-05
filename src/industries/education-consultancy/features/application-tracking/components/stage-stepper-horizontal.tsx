"use client";

import { useState } from "react";
import { CheckIcon, TrophyIcon, XCircleIcon, CircleNotchIcon } from "@/components/icons";
import { toast } from "sonner";
import type { ApplicationStage } from "@/types/database";

interface StageStepperHorizontalProps {
  stages: ApplicationStage[];
  currentStageId: string;
  applicationId: string;
  canManage: boolean;
  onStageChange: (newStageId: string, newStatus: string) => void;
  /** stage id -> ISO date the application reached that stage (lib/stage-dates.ts). Optional: no date = tick + name only. */
  stageDates?: Record<string, string>;
}

function formatReached(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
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
  applicationId,
  canManage,
  onStageChange,
  stageDates,
}: StageStepperHorizontalProps) {
  const [advancingTo, setAdvancingTo] = useState<string | null>(null);

  const currentStage = stages.find((s) => s.id === currentStageId);
  const currentPosition = currentStage?.position ?? 0;

  async function handleStageClick(stage: ApplicationStage) {
    if (!canManage) return;
    if (stage.id === currentStageId) return;
    if (advancingTo) return;

    setAdvancingTo(stage.id);
    try {
      const res = await fetch(`/api/v1/applications/${applicationId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stage_id: stage.id }),
      });
      if (!res.ok) throw new Error("Couldn't update stage. Try again.");

      const { data } = await res.json();
      const newStatus: string = data?.status ?? stage.slug;

      onStageChange(stage.id, newStatus);

      if (stage.terminal_type === "won") toast.success("Application enrolled!");
      else if (stage.terminal_type === "lost") toast.error("Application ended.");
    } catch {
      toast.error("Couldn't update stage. Please try again.");
    } finally {
      setAdvancingTo(null);
    }
  }

  const currentIndex = stages.findIndex((s) => s.id === currentStageId);
  const doneStages = stages.filter((s) => s.position < currentPosition);

  return (
    <div>
      <div role="group" aria-label="Application stage" className="relative flex w-full overflow-hidden">
        {stages.map((stage) => {
          const isPast = stage.position < currentPosition;
          const isCurrent = stage.id === currentStageId;
          const isLoading = advancingTo === stage.id;
          const isClickable = canManage && !isCurrent && !advancingTo;
          const isTerminalWon = stage.terminal_type === "won";
          const isTerminalLost = stage.terminal_type === "lost";

          const tone = isCurrent
            ? isTerminalWon
              ? "bg-[#1e7b34] font-semibold text-white"
              : isTerminalLost
              ? "bg-[#b3261e] font-semibold text-white"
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
                  {isCurrent && isTerminalLost && <XCircleIcon className="mr-1 inline h-3 w-3 align-[-1px]" aria-hidden />}
                  {stage.name}
                </span>
                {isCurrent && (
                  <small className="flex items-center gap-1 text-[9px] font-medium leading-tight opacity-80 max-[899px]:hidden">
                    {isLoading ? <CircleNotchIcon className="h-3 w-3 animate-spin" aria-hidden /> : "You are here"}
                  </small>
                )}
                {!isCurrent && isLoading && <CircleNotchIcon className="mt-0.5 h-3 w-3 animate-spin" aria-hidden />}
                {isTerminalWon && (
                  <em className={`text-[9px] font-semibold leading-tight not-italic max-[899px]:hidden ${isCurrent ? "text-white" : "text-[#1e7b34]"}`}>Enrolled</em>
                )}
                {isTerminalLost && (
                  <em className={`text-[9px] font-semibold leading-tight not-italic max-[899px]:hidden ${isCurrent ? "text-white" : "text-[#b3261e]"}`}>Ended</em>
                )}
              </span>
            </button>
          );
        })}
      </div>

      {/* Phone: only the current name is on the bar, so say where we are. */}
      {currentStage && (
        <p className="mt-2 hidden text-xs text-[#6b6f76] max-[899px]:block" data-testid="stage-position">
          <b className="font-semibold text-[#101112]">{currentStage.name}</b> · stage {currentIndex + 1} of {stages.length}
        </p>
      )}

      {/* Completed stages as one compact row of chips (wraps), with the date each was reached (no date = none shown, never guessed). */}
      {doneStages.length > 0 && (
        <ol
          data-testid="stage-trail"
          className="mt-2 flex list-none flex-wrap gap-1.5 p-0"
        >
          {doneStages.map((stage) => {
            const reached = stageDates?.[stage.id];
            return (
              <li key={stage.id} className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full bg-[#f3f4f6] py-0.5 pl-1 pr-2.5 text-[11px] leading-4">
                <span aria-hidden className="grid size-4 flex-none place-items-center rounded-full bg-[#141414] text-white">
                  <CheckIcon className="h-2.5 w-2.5" />
                </span>
                <b className="truncate font-semibold">{stage.name}</b>
                {reached && <span className="flex-none text-[#6b6f76]">· {formatReached(reached)}</span>}
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
