"use client";

// EDGEX-216 item 4 / EDGEX-234: the Application page's stage controls: the Move block in the left column (blue "Move to <next> →",
// "↶ Revert to <prev>", "Move to… ⌄" with every stage, ended ones last in red) and the "Move to <stage>?" check.
// All of them go through useStageMove.

import { ArrowBendUpLeftIcon, ArrowRightIcon, CaretDownIcon, CheckIcon, CircleNotchIcon, ArrowsLeftRightIcon } from "@/components/icons";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";
import type { ApplicationStage } from "@/types/database";
import { confirmBody, menuStages, moveBlockKind, nextStage, prevActiveStage } from "../lib/stage-move";
import type { StageMove } from "../hooks/use-stage-move";

// Same look as the lead page's Stage card (lead-detail/stage-card.tsx): blue full-width button, quiet footer row.
const BTN = "inline-flex h-[26px] items-center gap-1.5 whitespace-nowrap rounded-[8px] px-1.5 text-[13px] font-medium text-black/[.63] outline-none hover:bg-[#f6f7f9] hover:text-[#101112] focus-visible:ring-2 focus-visible:ring-[#266df0]/50 disabled:cursor-not-allowed disabled:opacity-40";

/** The ⌄ menu's rows, in one place: active stages, a separator, then the ended (lost) ones in red. */
export function StageMenuItems({ stages, currentStageId, move }: { stages: ApplicationStage[]; currentStageId: string; move: StageMove }) {
  const next = nextStage(stages, currentStageId);
  const { main, ended } = menuStages(stages);
  const busy = move.movingTo !== null;

  const item = (s: ApplicationStage) => {
    const isCurrent = s.id === currentStageId;
    const isNext = s.id === next?.id;
    return (
      <DropdownMenuItem
        key={s.id} disabled={isCurrent || busy} onSelect={() => move.request(s)} data-testid={`stage-menu-${s.id}`}
        className={cn("h-8 gap-2 px-2 text-[14px] font-medium", s.terminal_type === "lost" && "text-[#b3261e] data-[highlighted]:text-[#b3261e]", isNext && "bg-[#f6f7f9]")}
      >
        <span className="flex size-4 shrink-0 items-center justify-center">{isCurrent && <CheckIcon className="size-4" aria-hidden />}</span>
        {/* The stage's own colour (the same one the board uses), EDGEX-216 item 5. */}
        <span aria-hidden data-testid="stage-menu-dot" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: s.color || "#9ca3af" }} />
        <span className="min-w-0 truncate">{s.name}</span>
        {isCurrent && <span className="ml-auto text-[12px] text-black/50">now</span>}
        {isNext && <span className="ml-auto text-[12px] text-black/50">next</span>}
      </DropdownMenuItem>
    );
  };

  return (
    <>
      {main.map(item)}
      {ended.length > 0 && <DropdownMenuSeparator />}
      {ended.map(item)}
    </>
  );
}

/** EDGEX-234: the Application page's Move block (left column, under the student's quick actions). Blue "Move to <next> →",
 *  then "↶ Revert to <prev>" and "Move to… ⌄". Every move goes through `move` (useStageMove), so checks and Undo are unchanged. */
export function StageMoveBlock({ stages, currentStageId, move }: { stages: ApplicationStage[]; currentStageId: string; move: StageMove }) {
  const current = stages.find((s) => s.id === currentStageId) ?? null;
  const kind = moveBlockKind(stages, currentStageId);
  const next = nextStage(stages, currentStageId);
  const prev = prevActiveStage(stages, currentStageId);
  const busy = move.movingTo !== null;

  // Button-sized when the columns stack (under 1200px) instead of stretching across the page.
  return (
    <div className="px-4 max-[1199px]:max-w-[400px]" data-testid="stage-move-block" data-kind={kind}>
      {kind === "normal" && next && (
        <button
          type="button" disabled={busy} onClick={() => move.request(next)} title={`Move to ${next.name}`}
          data-testid="stage-move-next"
          className="flex h-8 w-full items-center justify-center gap-1.5 rounded-[8px] bg-[#266df0] text-[14px] font-medium text-white outline-none hover:bg-[#1d5bd0] focus-visible:ring-2 focus-visible:ring-[#266df0]/50 disabled:opacity-60"
        >
          {move.movingTo === next.id && <CircleNotchIcon className="size-3.5 animate-spin" aria-hidden />}
          <span className="min-w-0 truncate">Move to {next.name}</span>
          {move.movingTo !== next.id && <ArrowRightIcon className="size-[14px] shrink-0" aria-hidden />}
        </button>
      )}
      {kind === "last" && (
        <button
          type="button" disabled data-testid="stage-move-next" title="This is the last active stage"
          className="flex h-8 w-full cursor-not-allowed items-center justify-center gap-1.5 rounded-[8px] bg-[#f0f1f2] text-[14px] font-medium text-black/[.38]"
        >
          {move.movingTo !== null && <CircleNotchIcon className="size-3.5 animate-spin" aria-hidden />}
          Last stage
        </button>
      )}
      {(kind === "won" || kind === "lost") && (
        <p className="m-0 flex items-center gap-2 text-[13px] leading-[18px] text-black/[.63]" data-testid={kind === "won" ? "stage-move-won" : "stage-move-ended"}>
          <span aria-hidden className={cn("size-2 shrink-0 rounded-full", kind === "won" ? "bg-[#15803d]" : "bg-[#b3261e]")} />
          <span className="min-w-0">
            {kind === "won" ? `${current?.name ?? "This stage"} · final stage` : `Ended · ${current?.name ?? "this stage"}. Use Move to… to reopen.`}
          </span>
        </p>
      )}
      <div className="mt-1.5 flex items-center gap-0.5">
        {prev && (
          <button
            type="button" disabled={busy} onClick={() => move.request(prev)} title={`Revert to ${prev.name}`}
            data-testid="stage-move-revert" className={cn(BTN, "min-w-0 shrink")}
          >
            <ArrowBendUpLeftIcon className="size-3 shrink-0" aria-hidden /><span className="min-w-0 truncate">Revert to {prev.name}</span>
          </button>
        )}
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger disabled={busy} aria-label="Pick another stage" data-testid="stage-move-menu" className={cn(BTN, "shrink-0")}>
            Move to…<CaretDownIcon className="size-3" aria-hidden />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-[240px]" aria-label={current ? `Stage: ${current.name}` : "Stages"}>
            <StageMenuItems stages={stages} currentStageId={currentStageId} move={move} />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

export function StageMoveConfirm({ stages, currentStageId, move }: { stages: ApplicationStage[]; currentStageId: string; move: StageMove }) {
  const p = move.pending;
  const currentName = stages.find((s) => s.id === currentStageId)?.name ?? "the current stage";
  const danger = p?.kind === "end";
  return (
    <AlertDialog open={p !== null} onOpenChange={(o) => { if (!o) move.cancel(); }}>
      <AlertDialogContent data-testid="stage-move-confirm">
        <AlertDialogHeader tone={danger ? "danger" : "default"} icon={<ArrowsLeftRightIcon aria-hidden />}>
          <AlertDialogTitle>Move to {p?.stage.name}?</AlertDialogTitle>
          <AlertDialogDescription>{p ? confirmBody(p.kind, currentName, p.stage.name) : ""}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction variant={danger ? "destructive" : "default"} onClick={() => move.confirm()}>
            Move to {p?.stage.name}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
