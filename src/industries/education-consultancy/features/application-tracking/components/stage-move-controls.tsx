"use client";

// EDGEX-216 item 4 / EDGEX-234: the Application page's stage controls: the Move block in the left column (blue "Move to <next> →",
// "↶ Revert to <prev>", "Move to… ⌄" with every stage, ended ones last in red) and the "Move to <stage>?" check.
// All of them go through useStageMove.

import { useMemo, useState } from "react";
import { ArrowBendUpLeftIcon, ArrowRightIcon, CaretDownIcon, CheckCircleIcon, CircleIcon, CircleNotchIcon, ArrowsLeftRightIcon } from "@/components/icons";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { cn } from "@/lib/utils";
import type { ApplicationStage } from "@/types/database";
import { Picker, type PickerOption } from "../../lead-detail/picker";
import { statusTint } from "../../lead-detail/lib/status-tint";
import { daysInStage } from "../../record-preview/lib/labels";
import { confirmBody, menuStages, moveBlockKind, nextStage, prevActiveStage } from "../lib/stage-move";
import type { StageMove } from "../hooks/use-stage-move";
import { hasRequirement, missingForMove, requiredForMove, type RequirementField, type RequirementValues } from "../lib/stage-requirements";

// Same look as the lead page's Stage card (lead-detail/stage-card.tsx): blue full-width button, quiet footer row.
const BTN = "inline-flex h-[26px] items-center gap-1.5 whitespace-nowrap rounded-[8px] px-1.5 text-[13px] font-medium text-black/[.63] outline-none hover:bg-[#f6f7f9] hover:text-[#101112] focus-visible:ring-2 focus-visible:ring-[#266df0]/50 disabled:cursor-not-allowed disabled:opacity-40";

/** EDGEX-269: the application page's Stage card, in the lead page's StageCard look (that component is built around lead statuses,
 *  the segment bar and Archive, so this uses the same classes and markup with its own contents; the page's stage bar stays above).
 *  Tinted top (stage dot, name, days in stage), "Next: X", the blue Move button, then Revert (always shown) and Move to… (the lead
 *  page's Picker). Every move goes through `move` (useStageMove), so checks and Undo are unchanged. */
export function StageMoveBlock({ stages, currentStageId, move, stageChangedAt, values, isOwner = false, onAdd }: {
  stages: ApplicationStage[]; currentStageId: string; move: StageMove; stageChangedAt?: string | null;
  /** EDGEX-270: the application's own values; with them the card shows the "still needed" checklist and "N missing" in Move to…. */
  values?: RequirementValues;
  /** Owners skip the checks (EDGEX-183): Move stays enabled, as on the lead page. */
  isOwner?: boolean;
  /** "Add" next to a missing item: opens Edit application at that field. */
  onAdd?: (field: RequirementField) => void;
}) {
  const [moveOpen, setMoveOpen] = useState(false);
  const current = stages.find((s) => s.id === currentStageId) ?? null;
  const kind = moveBlockKind(stages, currentStageId);
  const next = nextStage(stages, currentStageId);
  const prev = prevActiveStage(stages, currentStageId);
  const busy = move.movingTo !== null;
  const tint = statusTint(current?.color);
  const days = daysInStage(stageChangedAt).replace(" in stage", "");

  // "Move to…": every stage by position, the current one greyed with "Current ✓", ended (lost) ones last under their own heading.
  const options: PickerOption[] = useMemo(() => {
    const { main, ended } = menuStages(stages);
    const opt = (s: ApplicationStage, group: string): PickerOption => {
      // A forward stage the application isn't ready for is greyed with "N missing" (back and ended stages are always pickable; owners may still pick).
      const missing = values && s.id !== currentStageId ? missingForMove(values, stages, currentStageId, s.id).length : 0;
      return {
      value: s.id, label: s.name, group, disabled: s.id === currentStageId || busy || (missing > 0 && !isOwner),
      secondary: s.id === currentStageId ? "Current" : missing > 0 ? `${missing} missing` : undefined,
      secondaryTone: missing > 0 ? "warn" : undefined,
      icon: <span aria-hidden data-testid="stage-menu-dot" className="mr-2 size-2 shrink-0 rounded-full" style={{ backgroundColor: s.color || "#9ca3af" }} />,
      };
    };
    return [...main.map((s) => opt(s, "")), ...ended.map((s) => opt(s, "Ended"))];
  }, [stages, currentStageId, busy, values, isOwner]);

  // EDGEX-270: what the move to the next stage needs, and what is already there.
  const rows = values && next ? requiredForMove(stages, currentStageId, next.id).map((i) => ({ ...i, ok: hasRequirement(values, i) })) : [];
  const missingNames = rows.filter((r) => !r.ok).map((r) => r.label);
  const blocked = missingNames.length > 0 && !isOwner;
  const done = rows.length - missingNames.length;

  return (
    <section aria-label="Stage" data-testid="stage-move-block" data-kind={kind} className="mx-3 overflow-hidden rounded-[12px] border border-[#eeeff1] max-[430px]:mx-4">
      <div data-testid="stage-card-top" className="flex items-center gap-[9px] px-3 py-3" style={{ background: tint.bg, borderBottom: `1px solid ${tint.border}` }}>
        <span aria-hidden className="size-2.5 shrink-0 rounded-full shadow-[inset_0_0_0_1px_rgba(0,0,0,.08)]" style={{ background: tint.dot }} />
        <span className="min-w-0 flex-1 truncate text-[15px] font-semibold leading-5" style={{ color: tint.text }} data-testid="stage-card-name">{current?.name ?? "No stage"}</span>
        {days && <span className="shrink-0 text-[12px] font-medium text-black/50" data-testid="stage-card-days">{days}</span>}
      </div>
      <div className="px-3 pb-3 pt-2.5">
        {kind === "normal" && next && (
          <>
            <div className="flex items-center gap-1.5 text-[12px] font-medium leading-4 text-black/[.63]">
              <span>Next: <b className="font-semibold text-[#101112]">{next.name}</b></span>
              {rows.length > 0 && (
                <span data-testid="stage-progress" className={cn("ml-auto", missingNames.length === 0 ? "text-[#12805c]" : "text-black/50")}>{done} of {rows.length}</span>
              )}
            </div>
            {rows.length > 0 && (
              <ul className="m-0 mt-1.5 list-none p-0" data-testid="stage-checklist">
                {rows.map((r) => (
                  <li key={r.id} className="flex h-7 items-center gap-2 text-[13px]">
                    {r.ok ? <CheckCircleIcon aria-label="Done" className="size-[14px] shrink-0 text-[#12805c]" /> : <CircleIcon aria-label="To do" className="size-[14px] shrink-0 text-[#b25e09]" />}
                    <span className={cn("min-w-0 flex-1 truncate", r.ok && "text-black/50")}>{r.label}</span>
                    {!r.ok && onAdd && (
                      <button type="button" onClick={() => onAdd(r.field)} className="shrink-0 rounded-[4px] text-[13px] text-[#266df0] outline-none hover:underline focus-visible:ring-2 focus-visible:ring-[#266df0]/50">Add</button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <button
              type="button" disabled={busy || blocked} onClick={() => move.request(next)}
              title={blocked ? `Still needed: ${missingNames.join(", ")}` : `Move to ${next.name}`}
              data-testid="stage-move-next"
              className={cn(
                "mt-2 flex h-8 w-full items-center justify-center gap-1.5 rounded-[8px] text-[14px] font-medium outline-none focus-visible:ring-2 focus-visible:ring-[#266df0]/50",
                blocked ? "cursor-not-allowed bg-[#f0f1f2] text-black/[.38]" : "bg-[#266df0] text-white hover:bg-[#1d5bd0] disabled:opacity-60",
              )}
            >
              {move.movingTo === next.id && <CircleNotchIcon className="size-3.5 animate-spin" aria-hidden />}
              <span className="min-w-0 truncate">Move to {next.name}</span>
              {move.movingTo !== next.id && !blocked && <ArrowRightIcon className="size-[14px] shrink-0" aria-hidden />}
            </button>
          </>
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
          {/* Always shown: on the first stage it is greyed out, so people know it exists. */}
          <button
            type="button" disabled={busy || !prev} onClick={() => prev && move.request(prev)}
            title={prev ? `Revert to ${prev.name}` : "Already at the first stage"}
            data-testid="stage-move-revert" className={cn(BTN, "min-w-0 shrink")}
          >
            <ArrowBendUpLeftIcon className="size-3 shrink-0" aria-hidden /><span className="min-w-0 truncate">{prev ? `Revert to ${prev.name}` : "Revert"}</span>
          </button>
          <span className="min-w-0 flex-1" />
          <Picker
            open={moveOpen} onOpenChange={setMoveOpen} options={options} selected={[currentStageId]} placeholder="Move to…"
            onPick={(id) => { const s = stages.find((x) => x.id === id); if (s) move.request(s); }}
          >
            <button
              type="button" disabled={busy} aria-haspopup="listbox" aria-expanded={moveOpen} aria-label="Pick another stage"
              data-testid="stage-move-menu" onClick={() => setMoveOpen((o) => !o)} className={cn(BTN, "shrink-0")}
            >
              Move to…<CaretDownIcon className="size-3" aria-hidden />
            </button>
          </Picker>
        </div>
      </div>
    </section>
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
