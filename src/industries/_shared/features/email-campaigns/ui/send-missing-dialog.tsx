"use client";

// "Send to missing people" (EDGEX-330): who will get the campaign, who is left out and why, and the same
// type-the-number guard as the first send.

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { WarningIcon } from "@/components/icons";
import { emailBlastGet, emailBlastSend, EmailBlastApiError } from "../lib/api-client";

interface Missing {
  willGet: number;
  leftOut: {
    onList: number;
    sameSubject: number;
    sameSubjectCampaigns: string[];
    noEmail: number;
    malformed: number;
    suppressed: number;
    duplicateEmail: number;
    maybeSent: number;
  };
  cap: { dailyCap: number; sentToday: number; remaining: number };
}

const number = (n: number) => n.toLocaleString("en-US");

export function SendMissingDialog({ blastId, onClose, onSent }: { blastId: string; onClose: () => void; onSent: () => void }) {
  const url = `/api/v1/email-blasts/${blastId}/send-missing`;
  const [missing, setMissing] = useState<Missing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [sending, setSending] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    emailBlastGet<Missing>(url)
      .then(({ data }) => setMissing(data))
      .catch((e) => setError(e instanceof EmailBlastApiError ? e.message : "Couldn't count who is missing. Try again."));
  }, [url, attempt]);

  async function send() {
    if (!missing) return;
    setSending(true);
    setError(null);
    try {
      await emailBlastSend(url, "POST", { expected: missing.willGet });
      toast.success("Sending started.");
      onSent();
      onClose();
    } catch (e) {
      setError(e instanceof EmailBlastApiError ? e.message : "Couldn't send. Try again.");
      // The number may have changed: count again and have it typed again.
      setTyped("");
      setAttempt((n) => n + 1);
    } finally {
      setSending(false);
    }
  }

  const out = missing?.leftOut;
  const lines = out
    ? (
        [
          [out.onList, "Already on this campaign's list"],
          [out.maybeSent, "May already have been sent"],
          [out.sameSubject, `Got the same subject in another campaign in the last 30 days (${out.sameSubjectCampaigns.join(", ")})`],
          [out.noEmail, "No email address"],
          [out.malformed, "Wrong email address"],
          [out.suppressed, "Unsubscribed"],
          [out.duplicateEmail, "Duplicate address"],
        ] as const
      ).filter(([count]) => count > 0)
    : [];

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Send to missing people</DialogTitle>
          <DialogDescription>
            This sends the same email to people who match this campaign&apos;s filter and are not on its list yet.
          </DialogDescription>
        </DialogHeader>

        {!missing ? (
          !error && <p className="text-sm text-muted-foreground">Counting who is missing…</p>
        ) : (
          <div className="space-y-4 text-sm">
            <div className="rounded-md border p-3">
              <p className="text-xs text-muted-foreground">Will get it</p>
              <p className="text-lg font-semibold tabular-nums">{number(missing.willGet)}</p>
            </div>
            {lines.length > 0 && (
              <div>
                <p className="mb-1.5 text-xs font-medium text-muted-foreground">Left out</p>
                <ul className="space-y-1">
                  {lines.map(([count, label]) => (
                    <li key={label} className="flex items-start justify-between gap-3">
                      <span className="min-w-0 break-words text-muted-foreground">{label}</span>
                      <span className="shrink-0 font-medium tabular-nums">{number(count)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <p className="text-xs text-muted-foreground">New leads that match the filter are included.</p>
            {missing.willGet > missing.cap.remaining && (
              <div className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
                <WarningIcon className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  This is more than today&apos;s remaining send capacity ({number(missing.cap.remaining)} of{" "}
                  {number(missing.cap.dailyCap)}/day). The rest go out automatically once the limit resets.
                </span>
              </div>
            )}
            {missing.willGet === 0 ? (
              <p className="font-medium">Everyone who matches is already on the list.</p>
            ) : (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor="missing-count" className="text-xs">
                  Type <span className="font-semibold tabular-nums">{missing.willGet}</span> to confirm
                </Label>
                <Input id="missing-count" inputMode="numeric" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
              </div>
            )}
          </div>
        )}

        {error && <p className="text-sm text-destructive">{error}</p>}

        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={onClose} disabled={sending}>
            Cancel
          </Button>
          {!!missing?.willGet && (
            <Button variant="destructive" onClick={send} disabled={sending || typed.trim() !== String(missing.willGet)}>
              {sending ? "Sending…" : "Send"}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
