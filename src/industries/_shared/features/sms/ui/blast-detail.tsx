"use client";

// Blast detail — status pill, aggregate counts, per-recipient rows including
// `suppressed` and `failed` with the provider's reason (SMS-PHASE3B-BRIEF.md §4).
// Polls while queued/sending so Send's caller lands on a live view.

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { smsGet, smsSend, SmsApiError } from "../lib/api-client";
import type { SmsBlastRecipientRow, SmsBlastRow, SmsBlastStatus, SmsSettings } from "../lib/types";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SchedulePicker } from "../../email-campaigns/ui/schedule-picker";
import { goesOutLabel, timeZoneLabel, toCompanyLocal, wallClockLabel } from "../../email-campaigns/lib/company-time";
import { realSendTime } from "../lib/schedule";
import { QuietHoursNote } from "./quiet-hours-note";
import { PageTitle } from "@/components/ui/page-title";
import { StatusDot, type StatusDotTone } from "@/components/ui/status-dot";
import { formatDateTime } from "@/lib/date";
import { StatTile, StatTileRow } from "@/components/ui/stat-tile";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

interface BlastDetailProps {
  blast: SmsBlastRow;
  canSendSms: boolean;
  onRefresh: () => void;
}

const STATUS_TONE: Record<SmsBlastStatus, StatusDotTone> = {
  draft: "neutral",
  scheduled: "info",
  queued: "info",
  sending: "warning",
  sent: "success",
  partially_failed: "danger",
  failed: "danger",
  cancelled: "danger",
};

const POLLING_STATUSES = new Set<SmsBlastStatus>(["queued", "sending", "scheduled"]);
const CANCELLABLE_STATUSES = new Set<SmsBlastStatus>(["scheduled", "queued", "sending"]);
const POLL_INTERVAL_MS = 4000;
const RECIPIENTS_PAGE_SIZE = 50;

const RECIPIENT_STATUS_TONE: Record<string, StatusDotTone> = {
  queued: "neutral",
  deferred: "neutral",
  sending: "warning",
  submitted: "info",
  delivered: "success",
  failed: "danger",
  suppressed: "neutral",
  cancelled: "danger",
};

export function BlastDetail({ blast, canSendSms, onRefresh }: BlastDetailProps) {
  const [cancelling, setCancelling] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [settings, setSettings] = useState<SmsSettings | null>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [changeOpen, setChangeOpen] = useState(false);
  const [sendAt, setSendAt] = useState("");
  const [saving, setSaving] = useState(false);
  const scheduled = blast.status === "scheduled";
  const timeZone = settings?.resolved_timezone;
  const goesOut = scheduled && blast.scheduled_for && settings && timeZone ? realSendTime(new Date(blast.scheduled_for), settings, timeZone) : null;

  const [recipients, setRecipients] = useState<SmsBlastRecipientRow[]>([]);
  const [recipientsPage, setRecipientsPage] = useState(1);
  const [recipientsTotalPages, setRecipientsTotalPages] = useState(1);
  const [recipientsLoading, setRecipientsLoading] = useState(false);

  const loadRecipients = useCallback(
    async (page: number) => {
      setRecipientsLoading(true);
      try {
        const { data, meta } = await smsGet<SmsBlastRecipientRow[]>(
          `/api/v1/sms/blasts/${blast.id}/messages?page=${page}&pageSize=${RECIPIENTS_PAGE_SIZE}`
        );
        setRecipients(data);
        setRecipientsTotalPages(meta?.totalPages ?? 1);
      } catch (e) {
        toast.error(e instanceof SmsApiError ? e.message : "Couldn't load recipients. Try again.");
      } finally {
        setRecipientsLoading(false);
      }
    },
    [blast.id]
  );

  useEffect(() => {
    if (!scheduled) return;
    smsGet<SmsSettings>("/api/v1/sms/settings")
      .then(({ data }) => setSettings(data))
      .catch(() => toast.error("Couldn't load your SMS settings. Reload the page."));
  }, [scheduled]);

  useEffect(() => {
    loadRecipients(recipientsPage);
    // blast.id changing (navigating to a different blast) resets to page 1 via the effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipientsPage, blast.id]);

  useEffect(() => {
    setRecipientsPage(1);
  }, [blast.id]);

  useEffect(() => {
    if (!POLLING_STATUSES.has(blast.status)) return;
    pollRef.current = setInterval(() => {
      onRefresh();
      loadRecipients(recipientsPage);
    }, POLL_INTERVAL_MS);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [blast.status, onRefresh, loadRecipients, recipientsPage]);

  async function handleCancel() {
    setCancelling(true);
    try {
      await smsSend(`/api/v1/sms/blasts/${blast.id}/cancel`, "POST");
      toast.success("Campaign canceled.");
      onRefresh();
    } catch (e) {
      toast.error(e instanceof SmsApiError ? e.message : "Couldn't cancel campaign. Try again.");
    } finally {
      setCancelling(false);
    }
  }

  async function handleChangeTime() {
    setSaving(true);
    try {
      await smsSend(`/api/v1/sms/blasts/${blast.id}/schedule`, "POST", { send_at_local: sendAt });
      toast.success("Time changed.");
      setChangeOpen(false);
      onRefresh();
    } catch (e) {
      toast.error(e instanceof SmsApiError ? e.message : "Couldn't change the time. Try again.");
      onRefresh();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-start justify-between">
        <div>
          <div className="flex items-center gap-2">
            <PageTitle>{blast.name}</PageTitle>
            <StatusDot tone={STATUS_TONE[blast.status]}>{blast.status.replace(/_/g, " ")}</StatusDot>
          </div>
          <p className="text-sm text-muted-foreground mt-1 whitespace-pre-wrap max-w-xl">{blast.body}</p>
        </div>
        {canSendSms && CANCELLABLE_STATUSES.has(blast.status) && (
          <Button variant="destructive" onClick={scheduled ? () => setConfirmCancel(true) : handleCancel} disabled={cancelling}>
            {cancelling ? "Cancelling…" : "Cancel campaign"}
          </Button>
        )}
      </div>

      {scheduled && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border bg-muted/30 p-4">
          <div>
            <p className="text-sm font-semibold">{goesOut && timeZone ? `Goes out ${goesOutLabel(goesOut.toISOString(), timeZone)}` : "Scheduled"}</p>
            <p className="text-xs text-muted-foreground">
              {timeZone && `${timeZoneLabel(timeZone)} · `}
              {blast.recipients_total - blast.recipients_suppressed} people · {blast.reserved_credits ?? 0} credits held
            </p>
          </div>
          {canSendSms && (
            <Button
              variant="outline"
              size="sm"
              disabled={!timeZone || !blast.scheduled_for}
              onClick={() => {
                setSendAt(toCompanyLocal(blast.scheduled_for!, timeZone!));
                setChangeOpen(true);
              }}
            >
              Change time
            </Button>
          )}
        </div>
      )}

      {blast.status === "cancelled" && !blast.started_at && (
        <p className="text-sm text-muted-foreground">Cancelled before it started. Nobody got it, and its credits went back to your balance.</p>
      )}
      {blast.status === "failed" && !blast.started_at && (
        <p className="text-sm text-muted-foreground">This was not sent. Nobody got it, and its credits went back to your balance.</p>
      )}

      {!scheduled && (
        <>
        <StatTileRow>
          <StatTile label="Total" value={blast.recipients_total} />
          <StatTile label="Sent" value={blast.recipients_sent} />
          <StatTile label="Failed" value={blast.recipients_failed} />
          <StatTile label="Suppressed" value={blast.recipients_suppressed} />
        </StatTileRow>

        <div className="grid grid-cols-3 gap-3 text-sm">
          <div>
            <span className="text-muted-foreground">Estimated credits </span>
            <span className="tabular-nums font-medium">{blast.estimated_credits ?? "—"}</span>
          </div>
          <div>
            <span className="text-muted-foreground">Reserved </span>
            <span className="tabular-nums font-medium">{blast.reserved_credits ?? "—"}</span>
          </div>
          <div>
            <span className="text-muted-foreground">Actual </span>
            <span className="tabular-nums font-medium">{blast.actual_credits ?? "—"}</span>
          </div>
        </div>
        </>
      )}

      <div>
        <div className="flex items-center justify-between mb-2">
          <p className="text-sm font-medium">Recipients</p>
          {recipientsTotalPages > 1 && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Button
                variant="outline"
                size="sm"
                disabled={recipientsPage <= 1 || recipientsLoading}
                onClick={() => setRecipientsPage((p) => Math.max(1, p - 1))}
              >
                Previous
              </Button>
              <span>
                Page {recipientsPage} of {recipientsTotalPages}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={recipientsPage >= recipientsTotalPages || recipientsLoading}
                onClick={() => setRecipientsPage((p) => Math.min(recipientsTotalPages, p + 1))}
              >
                Next
              </Button>
            </div>
          )}
        </div>

        {recipientsLoading && recipients.length === 0 ? (
          <p className="text-sm text-muted-foreground py-6 text-center">Loading recipients…</p>
        ) : recipients.length === 0 ? (
          <p className="text-sm text-muted-foreground py-6 text-center">No recipients yet.</p>
        ) : (
          <Table look="v2">
            <TableHeader>
              <TableRow>
                <TableHead>Phone</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Network</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Delivered at</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {recipients.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="tabular-nums">{r.to_phone}</TableCell>
                  <TableCell>
                    <StatusDot tone={RECIPIENT_STATUS_TONE[r.status] ?? "neutral"}>{r.status.replace(/_/g, " ")}</StatusDot>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{r.provider_network ?? "—"}</TableCell>
                  <TableCell className="text-muted-foreground">{r.error_message ?? r.error_code ?? "—"}</TableCell>
                  <TableCell className="text-muted-foreground">{r.delivered_at ? formatDateTime(r.delivered_at) : "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>

      <ConfirmDialog
        open={confirmCancel}
        onOpenChange={setConfirmCancel}
        title="Cancel this campaign?"
        description={`Nobody will get it, and the ${blast.reserved_credits ?? 0} credits go back to your balance. A cancelled campaign can't be started again.`}
        confirmLabel="Cancel campaign"
        cancelLabel="Keep it"
        busyLabel="Cancelling…"
        showKeyHint={false}
        onConfirm={handleCancel}
      />

      <Dialog open={changeOpen} onOpenChange={setChangeOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Change time</DialogTitle>
            <DialogDescription>The people and the credits stay the same.</DialogDescription>
          </DialogHeader>
          {timeZone && <SchedulePicker value={sendAt} onChange={setSendAt} timeZone={timeZone} />}
          <QuietHoursNote sendAtLocal={sendAt} settings={settings} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setChangeOpen(false)} disabled={saving}>
              Close
            </Button>
            <Button onClick={handleChangeTime} disabled={saving || !sendAt}>
              {saving ? "Saving…" : sendAt ? `Schedule for ${wallClockLabel(sendAt)}` : "Schedule"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
