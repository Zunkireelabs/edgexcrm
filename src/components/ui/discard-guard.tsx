"use client";

import { useCallback, useState } from "react";
import { useConfirm } from "@/components/ui/confirm-dialog";

/**
 * EDGEX-224: the one "Discard your changes?" question for every form in a Dialog or Sheet.
 *
 *   const { isDirty } = useChangeSnapshot(values, open);           // changed = differs from how it opened
 *   const guard = useDiscardGuard({ isDirty, onClose });
 *   <Dialog open={open} onOpenChange={guard.onOpenChange}>          // Esc and × ask when dirty
 *   (opened by its own <DialogTrigger>? pass onOpen: () => setOpen(true))
 *   <Button onClick={guard.requestClose}>Cancel</Button>            // Cancel asks when dirty
 *   onSaved → onClose()                                             // after Save/Send/Create: no question
 *   {guard.dialog}                                                  // render once
 */
export const DISCARD_TITLE = "Discard your changes?";
export const DISCARD_LINE = "What you typed will be lost.";

type Plain = null | boolean | number | string | Plain[] | { [k: string]: Plain };

/** Empty string, null, undefined and [] are all "nothing"; object keys holding nothing are dropped; keys are sorted. */
function normalise(v: unknown): Plain {
  if (v === undefined || v === null || v === "") return null;
  if (v instanceof Date) return v.toISOString();
  if (typeof v === "number" || typeof v === "boolean" || typeof v === "string") return v;
  if (Array.isArray(v)) return v.length === 0 ? null : v.map(normalise);
  if (typeof v === "object") {
    const out: { [k: string]: Plain } = {};
    for (const k of Object.keys(v as object).sort()) {
      const n = normalise((v as Record<string, unknown>)[k]);
      if (n !== null) out[k] = n;
    }
    return Object.keys(out).length === 0 ? null : out;
  }
  return null; // functions, symbols: never form values
}

/**
 * True when two sets of form values mean the same thing. Typing and deleting back counts as the same.
 * Pass files as something comparable (e.g. their names), not File objects.
 */
export function sameValues(a: unknown, b: unknown): boolean {
  return JSON.stringify(normalise(a)) === JSON.stringify(normalise(b));
}

/**
 * Remembers the values a form had when `key` last changed (pass `open`, or e.g. `${open}:${loadedId}` when Edit
 * data arrives after opening) and says whether the current values differ. Prefilled values are the starting point.
 * `rebase()` makes the current values the new starting point.
 */
export function useChangeSnapshot<T>(values: T, key: unknown) {
  const [snap, setSnap] = useState<{ key: unknown; values: T }>({ key, values });
  let base = snap.values;
  if (!Object.is(snap.key, key)) {
    // A new opening (or newly loaded data): the values right now are the starting point.
    setSnap({ key, values });
    base = values;
  }
  const rebase = useCallback((next?: T) => setSnap((s) => ({ key: s.key, values: next ?? values })), [values]);
  return { isDirty: !sameValues(values, base), rebase };
}

export interface DiscardGuardOptions {
  /** Whether the form differs from how it opened. A function is read at the moment of closing. */
  isDirty: boolean | (() => boolean);
  /** Really close the pop-up. Also call it directly after a successful Save / Send / Create. */
  onClose: () => void;
  /**
   * Open the pop-up. Needed when it opens through its own <DialogTrigger> / <SheetTrigger> (Radix then asks to open
   * via onOpenChange(true)); a pop-up opened only from outside can leave it out.
   */
  onOpen?: () => void;
  /** Where focus goes when the question closes (e.g. a page's own focus-return helper). */
  onCloseAutoFocus?: (e: Event) => void;
}

export function useDiscardGuard({ isDirty, onClose, onOpen, onCloseAutoFocus }: DiscardGuardOptions) {
  const { confirm, confirmDialog } = useConfirm();

  /** Resolves true when it's fine to throw the changes away (nothing changed, or the user chose Discard). */
  const confirmDiscard = useCallback(async () => {
    const dirty = typeof isDirty === "function" ? isDirty() : isDirty;
    if (!dirty) return true;
    return confirm({
      title: DISCARD_TITLE,
      description: DISCARD_LINE,
      confirmLabel: "Discard",
      cancelLabel: "Keep editing",
      tone: "danger",
      showKeyHint: false,
      onCloseAutoFocus,
    });
  }, [isDirty, confirm, onCloseAutoFocus]);

  /** For Cancel and custom close buttons. */
  const requestClose = useCallback(async () => {
    if (await confirmDiscard()) onClose();
  }, [confirmDiscard, onClose]);

  /** Pass to <Dialog onOpenChange> / <Sheet onOpenChange>: opening goes to onOpen; Esc and × go through the question. */
  const onOpenChange = useCallback((open: boolean) => {
    if (open) onOpen?.();
    else void requestClose();
  }, [onOpen, requestClose]);

  return { onOpenChange, requestClose, confirmDiscard, dialog: confirmDialog };
}
