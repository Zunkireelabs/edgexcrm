"use client";

// EDGEX-216 item 4: the Application page's stage controls: the dark "Move to <next> →" split button with its ⌄ menu of
// every stage (ended ones last, in red), and the "Move to <stage>?" check. All of them go through useStageMove.

import { CaretDownIcon, CheckIcon, CircleNotchIcon, ArrowsLeftRightIcon } from "@/components/icons";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";
import type { ApplicationStage } from "@/types/database";
import { confirmBody, menuStages, nextStage } from "../lib/stage-move";
import type { StageMove } from "../hooks/use-stage-move";

const DARK = "inline-flex h-7 items-center whitespace-nowrap bg-[#101112] text-[13px] font-medium text-white outline-none hover:bg-[#2b2d2f] focus-visible:ring-2 focus-visible:ring-[#266df0]/50 disabled:opacity-60";

export function StageMoveButton({ stages, currentStageId, move }: { stages: ApplicationStage[]; currentStageId: string; move: StageMove }) {
  const current = stages.find((s) => s.id === currentStageId) ?? null;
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
    <span className="inline-flex min-w-0" data-testid="stage-move-button">
      {next && (
        <button
          type="button" disabled={busy} onClick={() => move.request(next)} title={`Move to ${next.name}`}
          data-testid="stage-move-next"
          className={cn(DARK, "min-w-0 gap-1.5 rounded-l-[8px] px-3")}
        >
          {move.movingTo === next.id && <CircleNotchIcon className="size-3.5 animate-spin" aria-hidden />}
          <span className="min-w-0 max-w-[220px] truncate max-[600px]:max-w-[120px]">Move to {next.name}</span>
          <span aria-hidden>→</span>
        </button>
      )}
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger
          disabled={busy}
          aria-label={next ? "Pick another stage" : "Change stage"}
          data-testid="stage-move-menu"
          className={cn(DARK, next ? "rounded-r-[8px] border-l border-[#3a3b3d] px-2" : "gap-1.5 rounded-[8px] px-3")}
        >
          {!next && <><ArrowsLeftRightIcon className="size-3.5" aria-hidden /><span className="max-[430px]:hidden">Change stage</span></>}
          <CaretDownIcon className="size-3.5" aria-hidden />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-[240px]" aria-label={current ? `Stage: ${current.name}` : "Stages"}>
          {main.map(item)}
          {ended.length > 0 && <DropdownMenuSeparator />}
          {ended.map(item)}
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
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
