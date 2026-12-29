"use client";

// Review & Send — the last screen before a blast goes out. The email preview
// is the primary content (clients review the rendered message here), so this
// is a large two-pane dialog: the rendered sample email fills the left pane in
// a sandboxed iframe (isolated CSS = renders like a real inbox, not fighting
// the app's styles), the send decision + "type the count to confirm" gate sit
// in a fixed right pane whose action buttons never scroll away. Below `lg` the
// panes stack (preview on top, actions pinned at the bottom).
//
// Same "type the exact recipient count to enable Send" guard as SMS's
// send-confirm-dialog.tsx; email additionally shows the full /preview response
// because there's no per-recipient cost to browse first.

import { useState } from "react";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { WarningIcon } from "@/components/icons";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { EmailPreviewPane } from "./email-preview-pane";
import { SchedulePicker } from "./schedule-picker";
import { wallClockLabel } from "../lib/company-time";
import type { EmailBlastPreviewResponse } from "../lib/types";

interface SendConfirmDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  preview: EmailBlastPreviewResponse | null;
  sending: boolean;
  error: string | null;
  timeZone: string;
  /** With a "YYYY-MM-DDTHH:mm" company time = schedule; without = send now. */
  onConfirm: (sendAtLocal?: string) => void;
}

const EXCLUSION_LABELS: Record<keyof EmailBlastPreviewResponse["audience"]["excluded"], string> = {
  noEmail: "No email address",
  malformed: "Malformed address",
  suppressed: "On suppression list",
  duplicateEmail: "Duplicate address",
};

export function SendConfirmDialog({ open, onOpenChange, preview, sending, error, timeZone, onConfirm }: SendConfirmDialogProps) {
  const [typed, setTyped] = useState("");
  const [sampleIdx, setSampleIdx] = useState(0);
  const [when, setWhen] = useState("now");
  const [sendAt, setSendAt] = useState("");
  const later = when === "later";

  // Reset the transient confirm state on every close — covers Cancel, Escape,
  // and overlay click (all routed through here).
  function handleOpenChange(next: boolean) {
    if (!next) {
      setTyped("");
      setSampleIdx(0);
      setWhen("now");
      setSendAt("");
    }
    onOpenChange(next);
  }

  const recipientCount = preview?.audience.sendable ?? 0;
  const matches = typed.trim() === String(recipientCount);

  const shownExclusions = preview
    ? (Object.keys(EXCLUSION_LABELS) as (keyof typeof EXCLUSION_LABELS)[]).filter(
        (key) => preview.audience.excluded[key] > 0,
      )
    : [];

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="flex h-[90vh] w-[95vw] max-w-5xl flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl">
        <DialogHeader className="shrink-0 space-y-1 border-b px-6 py-4 text-left">
          <DialogTitle>Review &amp; send</DialogTitle>
          <DialogDescription>This cannot be undone once emails start going out.</DialogDescription>
        </DialogHeader>

        {!preview ? (
          <div className="flex flex-1 items-center justify-center text-sm text-muted-foreground">Preparing preview…</div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
            {/* ── Preview pane (primary content) ───────────────────────── */}
            {/* On a phone the picker needs the room, so the preview shows under Send now only. */}
            <section className={`h-[46vh] shrink-0 flex-col border-b lg:flex lg:h-auto lg:min-h-0 lg:flex-1 lg:border-b-0 lg:border-r ${later ? "hidden" : "flex"}`}>
              <EmailPreviewPane preview={preview} sampleIdx={sampleIdx} onSampleIdxChange={setSampleIdx} />
            </section>

            {/* ── Decision pane (never scrolls away) ───────────────────── */}
            <aside className="flex min-h-0 flex-1 flex-col lg:w-[360px] lg:flex-none">
              <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4 text-sm">
                <div className="grid grid-cols-2 gap-3">
                  <div className="rounded-md border p-3">
                    <p className="text-xs text-muted-foreground">Sendable</p>
                    <p className="text-lg font-semibold tabular-nums">{preview.audience.sendable}</p>
                  </div>
                  <div className="rounded-md border p-3">
                    <p className="text-xs text-muted-foreground">Matched</p>
                    <p className="text-lg font-semibold tabular-nums">{preview.audience.matched}</p>
                  </div>
                </div>

                {shownExclusions.length > 0 && (
                  <div>
                    <p className="mb-1.5 text-xs font-medium text-muted-foreground">Excluded</p>
                    <div className="flex flex-wrap gap-1.5">
                      {shownExclusions.map((key) => (
                        <Badge key={key} variant="outline" className="text-xs font-normal">
                          {EXCLUSION_LABELS[key]}: {preview.audience.excluded[key]}
                        </Badge>
                      ))}
                    </div>
                  </div>
                )}

                <div className="flex flex-col gap-1.5 rounded-md border p-3">
                  <div className="flex items-start justify-between gap-3">
                    <span className="shrink-0 text-muted-foreground">Sending as</span>
                    <span className="min-w-0 break-words text-right font-medium">{preview.sender.from}</span>
                  </div>
                  {preview.sender.replyTo && (
                    <div className="flex items-start justify-between gap-3">
                      <span className="shrink-0 text-muted-foreground">Reply-to</span>
                      <span className="min-w-0 break-words text-right font-medium">{preview.sender.replyTo}</span>
                    </div>
                  )}
                </div>

                <div className="flex flex-col gap-1.5">
                  <p className="text-xs font-medium text-muted-foreground">When</p>
                  <SegmentedControl
                    aria-label="When"
                    className="w-fit"
                    value={when}
                    onValueChange={setWhen}
                    items={[{ value: "now", label: "Send now" }, { value: "later", label: "Send later" }]}
                  />
                  {later && (
                    <>
                      <SchedulePicker value={sendAt} onChange={setSendAt} timeZone={timeZone} />
                      <p className="rounded-md border bg-muted/30 p-3 text-xs text-muted-foreground">
                        The list is checked again when it sends, so the number can change. New matches get it; people who
                        unsubscribed don&apos;t.
                      </p>
                    </>
                  )}
                </div>

                {later && preview.audience.sendable > preview.cap.dailyCap && (
                  <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
                    <WarningIcon className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>
                      This is more than the daily limit of {preview.cap.dailyCap} emails. The limit is applied on the day it
                      sends; the rest go out on the following days.
                    </span>
                  </div>
                )}

                {!later && preview.cap.willThrottle && (
                  <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
                    <WarningIcon className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>
                      This audience ({preview.audience.sendable}) exceeds today&apos;s remaining send capacity (
                      {preview.cap.remaining} of {preview.cap.dailyCap}/day, {preview.cap.sentToday} already sent today).
                      The first {preview.cap.remaining} will send now; the remaining {preview.cap.overCapBy} will send
                      automatically once the cap resets, shown as &ldquo;Throttled&rdquo; on the campaign until it completes.
                    </span>
                  </div>
                )}
              </div>

              <div className="shrink-0 space-y-3 border-t p-4">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="confirm-count" className="text-xs">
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

                <div className="flex flex-wrap justify-end gap-2">
                  <Button variant="outline" onClick={() => handleOpenChange(false)} disabled={sending}>
                    Cancel
                  </Button>
                  <Button
                    variant={later ? "default" : "destructive"}
                    disabled={!matches || sending || recipientCount === 0 || (later && !sendAt)}
                    onClick={() => onConfirm(later ? sendAt : undefined)}
                  >
                    {later
                      ? sending ? "Scheduling…" : sendAt ? `Schedule for ${wallClockLabel(sendAt)}` : "Schedule"
                      : sending ? "Sending…" : "Send now"}
                  </Button>
                </div>
              </div>
            </aside>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
