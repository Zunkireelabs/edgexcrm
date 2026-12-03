"use client";

import { useEffect, useRef, useState } from "react";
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
  return new Date(iso).toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric" });
}

// Chevron clip paths (12px points): first has a flat left edge, last a flat right edge, a lone one is a plain box.
const CHEVRON =
  "relative -mr-2 flex h-[52px] min-w-[112px] flex-1 basis-0 items-center justify-center px-4 pl-5 text-center text-[12px] font-medium leading-[1.15] outline-none transition-[filter] [clip-path:polygon(0_0,calc(100%-12px)_0,100%_50%,calc(100%-12px)_100%,0_100%,12px_50%)] first:pl-3 first:[clip-path:polygon(0_0,calc(100%-12px)_0,100%_50%,calc(100%-12px)_100%,0_100%)] last:mr-0 last:pr-3 last:[clip-path:polygon(0_0,100%_0,100%_100%,0_100%,12px_50%)] first:last:[clip-path:none] focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#266df0] max-[640px]:h-11 max-[640px]:min-w-0 max-[640px]:px-1 max-[640px]:pl-3";

export function StageStepperHorizontal({
  stages,
  currentStageId,
  applicationId,
  canManage,
  onStageChange,
  stageDates,
}: StageStepperHorizontalProps) {
  const [advancingTo, setAdvancingTo] = useState<string | null>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const currentRef = useRef<HTMLButtonElement>(null);

  // With many stages the bar scrolls sideways (each chevron keeps a readable minimum width);
  // centre the current stage so "You are here" is visible on load and after a stage change.
  useEffect(() => {
    const bar = barRef.current;
    const cur = currentRef.current;
    if (!bar || !cur) return;
    bar.scrollLeft = Math.max(0, cur.offsetLeft - (bar.clientWidth - cur.offsetWidth) / 2);
  }, [currentStageId]);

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
      if (!res.ok) throw new Error("Failed to update stage");

      const { data } = await res.json();
      const newStatus: string = data?.status ?? stage.slug;

      onStageChange(stage.id, newStatus);

      if (stage.terminal_type === "won") toast.success("Application enrolled!");
      else if (stage.terminal_type === "lost") toast.error("Application ended.");
    } catch {
      toast.error("Failed to update stage. Please try again.");
    } finally {
      setAdvancingTo(null);
    }
  }

  const currentIndex = stages.findIndex((s) => s.id === currentStageId);
  const doneStages = stages.filter((s) => s.position < currentPosition);

  return (
    <div>
      <div ref={barRef} role="group" aria-label="Application stage" className="relative flex w-full overflow-x-auto max-[640px]:overflow-hidden">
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
              ref={isCurrent ? currentRef : undefined}
              type="button"
              disabled={!isClickable}
              aria-current={isCurrent ? "step" : undefined}
              onClick={() => handleStageClick(stage)}
              title={isClickable ? `Move to ${stage.name}` : stage.name}
              className={[
                CHEVRON,
                tone,
                isCurrent ? "min-w-[150px] max-[640px]:flex-[3]" : "",
                isClickable ? "cursor-pointer hover:brightness-95" : "cursor-default",
              ]
                .filter(Boolean)
                .join(" ")}
            >
              <span className="flex min-w-0 flex-col items-center">
                <span className={`line-clamp-2 break-words ${isCurrent ? "" : "max-[640px]:sr-only"}`}>
                  {isCurrent && isTerminalWon && <TrophyIcon className="mr-1 inline h-3 w-3 align-[-1px]" aria-hidden />}
                  {isCurrent && isTerminalLost && <XCircleIcon className="mr-1 inline h-3 w-3 align-[-1px]" aria-hidden />}
                  {stage.name}
                </span>
                {isCurrent && (
                  <small className="mt-0.5 flex items-center gap-1 text-[10px] font-medium opacity-80 max-[640px]:hidden">
                    {isLoading ? <CircleNotchIcon className="h-3 w-3 animate-spin" aria-hidden /> : "You are here"}
                  </small>
                )}
                {!isCurrent && isLoading && <CircleNotchIcon className="mt-0.5 h-3 w-3 animate-spin" aria-hidden />}
                {isTerminalWon && (
                  <em className={`mt-0.5 text-[10px] font-semibold not-italic max-[640px]:hidden ${isCurrent ? "text-white" : "text-[#1e7b34]"}`}>Enrolled</em>
                )}
                {isTerminalLost && (
                  <em className={`mt-0.5 text-[10px] font-semibold not-italic max-[640px]:hidden ${isCurrent ? "text-white" : "text-[#b3261e]"}`}>Ended</em>
                )}
              </span>
            </button>
          );
        })}
      </div>

      {/* Phone: only the current name is on the bar, so say where we are. */}
      {currentStage && (
        <p className="mt-2.5 hidden text-xs text-[#6b6f76] max-[640px]:block" data-testid="stage-position">
          <b className="font-semibold text-[#101112]">{currentStage.name}</b> · stage {currentIndex + 1} of {stages.length}
        </p>
      )}

      {/* Completed stages with the date each was reached (no date = no date shown, never guessed). */}
      {doneStages.length > 0 && (
        <ol
          data-testid="stage-trail"
          className="mt-4 grid list-none grid-cols-[repeat(auto-fit,minmax(190px,1fr))] gap-3.5 p-0 max-[640px]:flex max-[640px]:flex-col-reverse max-[640px]:gap-2.5"
        >
          {doneStages.map((stage) => {
            const reached = stageDates?.[stage.id];
            return (
              <li key={stage.id} className="flex items-start gap-2.5 border-b-2 border-[#cfd0d3] pb-2.5">
                <span aria-hidden className="mt-px grid size-[22px] flex-none place-items-center rounded-full bg-[#141414] text-white">
                  <CheckIcon className="h-3 w-3" />
                </span>
                <div className="min-w-0">
                  <b className="block text-[13px] font-semibold">{stage.name}</b>
                  {reached && <span className="block text-xs text-[#6b6f76]">{formatReached(reached)}</span>}
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
