"use client";

import { useCallback, useRef, useState, type ReactNode } from "react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { DialogKeyHint } from "@/components/ui/dialog";
import { XIcon } from "@/components/icons";

/** Same look and behaviour as the lead page's delete dialog (EDGEX-199). Use it instead of the browser confirm box. */
export interface ConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: ReactNode;
  description?: ReactNode;
  confirmLabel?: string;
  /** The safe button (focused when the box opens). Default "Cancel". */
  cancelLabel?: string;
  busyLabel?: string;
  tone?: "danger" | "default";
  icon?: ReactNode;
  /** The "↵" hint on the confirm button. Turn off when the safe button has focus (Enter does not confirm). */
  showKeyHint?: boolean;
  /** Where focus goes when the box closes (e.g. a page's own focus-return helper). Default: Radix's own. */
  onCloseAutoFocus?: (e: Event) => void;
  onConfirm: () => void | Promise<void>;
}

export function ConfirmDialog({
  open, onOpenChange, title, description, confirmLabel = "Delete", cancelLabel = "Cancel", busyLabel, tone = "danger", icon, showKeyHint = true, onCloseAutoFocus, onConfirm,
}: ConfirmDialogProps) {
  const [busy, setBusy] = useState(false);
  const busyText = busyLabel ?? (confirmLabel === "Delete" ? "Deleting…" : `${confirmLabel}…`);

  async function run() {
    if (busy) return;
    setBusy(true);
    try {
      await onConfirm();
      onOpenChange(false);
    } catch {
      // Stay open; the caller shows its own error toast.
    } finally {
      setBusy(false);
    }
  }

  return (
    <AlertDialog open={open} onOpenChange={(o) => { if (!busy) onOpenChange(o); }}>
      <AlertDialogContent onCloseAutoFocus={onCloseAutoFocus}>
        <AlertDialogHeader icon={icon ?? (tone === "danger" ? <XIcon aria-hidden /> : undefined)} tone={tone === "danger" ? "danger" : undefined}>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          {description && <AlertDialogDescription>{description}</AlertDialogDescription>}
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{cancelLabel}</AlertDialogCancel>
          <AlertDialogAction
            variant={tone === "danger" ? "destructive" : undefined}
            disabled={busy}
            onClick={(e) => { e.preventDefault(); void run(); }}
          >
            {busy ? busyText : showKeyHint ? <>{confirmLabel} <DialogKeyHint>↵</DialogKeyHint></> : confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export interface ConfirmOptions {
  title: ReactNode;
  description?: ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  busyLabel?: string;
  tone?: "danger" | "default";
  icon?: ReactNode;
  showKeyHint?: boolean;
  onCloseAutoFocus?: (e: Event) => void;
}

/** `if (!(await confirm({ title: "Delete this?" }))) return;` — render `confirmDialog` once. */
export function useConfirm() {
  // `opts` is kept after closing so the text doesn't vanish while the dialog fades out.
  const [state, setState] = useState<{ opts: ConfirmOptions; open: boolean }>({ opts: { title: "" }, open: false });
  const resolver = useRef<((v: boolean) => void) | null>(null);

  const settle = useCallback((v: boolean) => {
    resolver.current?.(v);
    resolver.current = null;
    setState((s) => ({ ...s, open: false }));
  }, []);

  const confirm = useCallback((opts: ConfirmOptions) => new Promise<boolean>((resolve) => {
    resolver.current?.(false);
    resolver.current = resolve;
    setState({ opts, open: true });
  }), []);

  const confirmDialog = (
    <ConfirmDialog
      {...state.opts}
      open={state.open}
      onOpenChange={(o) => { if (!o) settle(false); }}
      onConfirm={() => settle(true)}
    />
  );
  return { confirm, confirmDialog };
}
