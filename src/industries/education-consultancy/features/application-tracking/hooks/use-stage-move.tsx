"use client";

// EDGEX-216 item 4: the ONE stage-change path for the Application page. The header button, its ⌄ menu, the Stage tile
// link and the stage bar all call `request(stage)`; big moves (ended stage, skip, back) wait for `confirm()`.
// Every move: PATCH /api/v1/applications/[id] { stage_id } → onStageChange → "Moved to X" toast with Undo (~8 s).
// Undo is the same PATCH back to the previous stage (known: activity then shows both moves, "days in stage" restarts).
// Leaving the application (another id, or the page unmounts) closes that toast, and a late Undo does nothing.

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { TrophyIcon } from "@/components/icons";
import type { Application, ApplicationStage } from "@/types/database";
import { confirmKind, type ConfirmKind } from "../lib/stage-move";
import { refusedMoveMessage } from "../lib/move-error";

export const UNDO_MS = 8000;

export interface StageMove {
  /** Stage id a request is running for (everything is locked meanwhile). */
  movingTo: string | null;
  /** The move waiting for the confirm dialog. */
  pending: { stage: ApplicationStage; kind: ConfirmKind } | null;
  request: (stage: ApplicationStage) => void;
  confirm: () => void;
  cancel: () => void;
}

/** What the PATCH answered: the new status slug, and the offer_type the server set with the move (EDGEX-230; undefined = not in the answer). */
interface StagePatchResult {
  status: string | null;
  offerType?: Application["offer_type"];
  /** The applied_date on the answer (EDGEX-233: the server fills it in on reaching the submit stage); undefined = not in the answer. */
  appliedDate?: string | null;
}

/** Fields an Undo sends explicitly so it puts back what the move changed (they win over the server's stage rules). */
interface UndoRestore {
  offerType?: Application["offer_type"];
  /** Always null: the move filled in the Applied date, so Undo clears it. */
  appliedDate?: null;
}

/** `restoreOffer` (Undo only): the offer_type the application had before the move, sent explicitly so it wins over the stage rule. */
async function patchStage(applicationId: string, stageId: string, restore?: UndoRestore): Promise<StagePatchResult> {
  const res = await fetch(`/api/v1/applications/${applicationId}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      stage_id: stageId,
      ...(restore?.offerType !== undefined ? { offer_type: restore.offerType } : {}),
      ...(restore?.appliedDate !== undefined ? { applied_date: restore.appliedDate } : {}),
    }),
  });
  if (!res.ok) throw new Error((await refusedMoveMessage(res)) ?? "stage update failed");
  const { data } = await res.json();
  const offerType = data && "offer_type" in data ? (data.offer_type as Application["offer_type"]) : undefined;
  const appliedDate = data && "applied_date" in data ? (data.applied_date as string | null) : undefined;
  return { status: (data?.status as string | undefined) ?? null, offerType, appliedDate };
}

/** onStageChange with the third argument only when the server sent offer_type (keeps the 2-argument call otherwise). */
function notify(cb: (id: string, status: string, offerType?: Application["offer_type"], appliedDate?: string | null) => void, id: string, status: string, offerType: Application["offer_type"] | undefined, appliedDate?: string | null) {
  if (appliedDate !== undefined) cb(id, status, offerType, appliedDate);
  else if (offerType === undefined) cb(id, status);
  else cb(id, status, offerType);
}

export function useStageMove({
  applicationId, stages, currentStageId, canManage, onStageChange, offerType, appliedDate,
}: {
  applicationId: string;
  stages: ApplicationStage[];
  currentStageId: string;
  canManage: boolean;
  onStageChange: (newStageId: string, newStatus: string, offerType?: Application["offer_type"], appliedDate?: string | null) => void;
  /** The application's offer_type now (EDGEX-230): Undo puts it back if the move changed it. */
  offerType?: Application["offer_type"];
  /** The application's applied_date now (EDGEX-233): Undo clears it if the move filled it in. */
  appliedDate?: string | null;
}): StageMove {
  const [movingTo, setMovingTo] = useState<string | null>(null);
  const [pending, setPending] = useState<StageMove["pending"]>(null);
  // A ref as well as state: a second click in the same tick must already see the lock.
  const busy = useRef(false);
  // The open "Moved to X" toast, and the application this page shows now (a late Undo must not touch another one).
  const toastId = useRef<string | number | null>(null);
  const liveAppId = useRef<string | null>(applicationId);
  useEffect(() => {
    liveAppId.current = applicationId;
    return () => {
      // Another application, or the page closed: nothing may act on the old one any more.
      liveAppId.current = null;
      if (toastId.current !== null) toast.dismiss(toastId.current);
      toastId.current = null;
    };
  }, [applicationId]);

  const run = useCallback(async (target: ApplicationStage) => {
    if (busy.current) return;
    busy.current = true;
    setMovingTo(target.id);
    const fromId = currentStageId;
    const from = stages.find((s) => s.id === fromId) ?? null;
    const offerBefore = offerType;
    const appliedBefore = appliedDate;
    try {
      const moved = await patchStage(applicationId, target.id);
      notify(onStageChange, target.id, moved.status ?? target.slug, moved.offerType, moved.appliedDate);
      // EDGEX-230: if the move changed the offer type, Undo sends the old one explicitly (it wins over the stage rule),
      // so Undo restores the stage AND the offer. Nothing changed (or unknown) -> no offer_type in the request.
      const restoreOffer = offerBefore !== undefined && moved.offerType !== undefined && moved.offerType !== offerBefore ? offerBefore : undefined;
      // EDGEX-233: if the move filled in the Applied date (there was none before), Undo clears it.
      const clearApplied = appliedBefore !== undefined && !appliedBefore && !!moved.appliedDate;
      const restore: UndoRestore = { offerType: restoreOffer, appliedDate: clearApplied ? null : undefined };

      const undo = async () => {
        toastId.current = null;
        if (busy.current || !from || liveAppId.current !== applicationId) return;
        busy.current = true;
        setMovingTo(from.id);
        try {
          const back = await patchStage(applicationId, from.id, restore);
          notify(onStageChange, from.id, back.status ?? from.slug, back.offerType, back.appliedDate);
          toast.success(`Moved back to ${from.name}`);
        } catch {
          toast.error("Couldn't undo. Move it back from the stage bar.");
        } finally {
          busy.current = false;
          setMovingTo(null);
        }
      };
      const won = target.terminal_type === "won";
      toastId.current = toast.success(won ? `Moved to ${target.name}. Application enrolled!` : `Moved to ${target.name}`, {
        duration: UNDO_MS,
        icon: won ? <TrophyIcon className="size-4 text-[#1e7b34]" aria-hidden /> : undefined,
        action: from ? { label: "Undo", onClick: () => void undo() } : undefined,
      });
    } catch (e) {
      // A refused move (EDGEX-270: "Still needed before Applied: ...") says why; anything else keeps the generic line.
      toast.error(e instanceof Error && e.message !== "stage update failed" ? e.message : "Couldn't update stage. Please try again.");
    } finally {
      busy.current = false;
      setMovingTo(null);
    }
  }, [applicationId, currentStageId, stages, onStageChange, offerType, appliedDate]);

  const request = useCallback((stage: ApplicationStage) => {
    if (!canManage || busy.current || stage.id === currentStageId) return;
    const kind = confirmKind(stages, currentStageId, stage.id);
    if (kind) setPending({ stage, kind });
    else void run(stage);
  }, [canManage, currentStageId, stages, run]);

  const confirm = useCallback(() => {
    const p = pending;
    setPending(null);
    if (p) void run(p.stage);
  }, [pending, run]);

  const cancel = useCallback(() => setPending(null), []);

  return { movingTo, pending, request, confirm, cancel };
}
