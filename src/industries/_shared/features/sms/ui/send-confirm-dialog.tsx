"use client";

// The last line of defence (SMS-PHASE3B-BRIEF.md §3): the user must type the
// exact recipient count to enable Send, and a red banner names the real
// consequence when sandbox is off. `sandboxed` is threaded down from the
// server shell (isSmsSandbox() has no client-safe equivalent and the
// /preview contract has no field for it — see sms/[id]/page.tsx) rather than
// fetched, since 3A's contract deliberately has no endpoint for it.

import { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { WarningIcon } from "@/components/icons";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { SchedulePicker } from "../../email-campaigns/ui/schedule-picker";
import { wallClockLabel } from "../../email-campaigns/lib/company-time";
import { QuietHoursNote } from "./quiet-hours-note";
import type { SmsSettings } from "../lib/types";

interface SendConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  recipientCount: number;
  /** Credits the send will hold, from the preview. */
  credits: number;
  /** Null until loaded: "Send later" waits for it, as the time zone comes from it. */
  settings: SmsSettings | null;
  sandboxed: boolean;
  sending: boolean;
  error: string | null;
  /** With a "YYYY-MM-DDTHH:mm" company time = schedule; without = send now. */
  onConfirm: (sendAtLocal?: string) => void;
}

export function SendConfirmDialog({ open, onOpenChange, recipientCount, credits, settings, sandboxed, sending, error, onConfirm }: SendConfirmDialogProps) {
  const [typed, setTyped] = useState("");
  const [when, setWhen] = useState("now");
  const [sendAt, setSendAt] = useState("");
  const later = when === "later";
  const timeZone = settings?.resolved_timezone;

  // Every close (Cancel, Escape, overlay) goes through here.
  function handleOpenChange(next: boolean) {
    if (!next) {
      setTyped("");
      setWhen("now");
      setSendAt("");
    }
    onOpenChange(next);
  }

  const matches = typed.trim() === String(recipientCount);

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Confirm send</DialogTitle>
          <DialogDescription>This cannot be undone once messages start going out.</DialogDescription>
        </DialogHeader>

        {!sandboxed && (
          <div className="flex items-start gap-2 rounded-md border border-destructive bg-destructive/10 p-3 text-sm text-destructive font-medium">
            <WarningIcon className="h-4 w-4 shrink-0 mt-0.5" />
            <span>
              This will send real SMS to {recipientCount} real phone number{recipientCount === 1 ? "" : "s"}.
            </span>
          </div>
        )}
        {sandboxed && (
          <div className="rounded-md border bg-muted p-3 text-sm text-muted-foreground">
            Sandbox mode is on — all {recipientCount} message{recipientCount === 1 ? "" : "s"} will be redirected to the configured test
            recipient(s), not the real audience.
          </div>
        )}

        <div className="flex flex-col gap-1.5">
          <p className="text-sm font-medium">When</p>
          <SegmentedControl
            aria-label="When"
            className="w-fit"
            value={when}
            onValueChange={setWhen}
            items={[{ value: "now", label: "Send now" }, { value: "later", label: "Send later" }]}
          />
          {later && timeZone && (
            <>
              <SchedulePicker value={sendAt} onChange={setSendAt} timeZone={timeZone} />
              <QuietHoursNote sendAtLocal={sendAt} settings={settings} />
              <p className="rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">
                The list of people is saved now, so leads you add later won&apos;t get it. {credits} credit{credits === 1 ? " is" : "s are"} held
                until it goes out.
              </p>
            </>
          )}
          {later && !timeZone && <p className="text-xs text-muted-foreground">Loading your SMS settings…</p>}
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="confirm-count">
            Type <span className="font-semibold tabular-nums">{recipientCount}</span> to confirm
          </Label>
          <Input
            id="confirm-count"
            inputMode="numeric"
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
            placeholder={String(recipientCount)}
            autoComplete="off"
          />
        </div>

        {error && <p className="text-sm text-destructive">{error}</p>}

        <DialogFooter>
          <Button variant="outline" onClick={() => handleOpenChange(false)} disabled={sending}>
            Cancel
          </Button>
          <Button
            variant={later ? "default" : "destructive"}
            disabled={!matches || sending || (later && (!sendAt || !timeZone))}
            onClick={() => onConfirm(later ? sendAt : undefined)}
          >
            {later ? (sending ? "Scheduling…" : sendAt ? `Schedule for ${wallClockLabel(sendAt)}` : "Schedule") : sending ? "Sending…" : "Send now"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
