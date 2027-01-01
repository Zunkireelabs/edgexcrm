"use client";

// Blast detail — status pill, aggregate counts, per-recipient rows including
// `suppressed` and `failed`/`bounced` with the provider's reason. Mirrors
// sms/ui/blast-detail.tsx. Polls while queued/sending/throttled so a caller
// lands on a live view — 'throttled' displays as in-progress with a resume
// note, never as complete (OUTREACH-PHASE1-BRIEF.md §6).

import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { SendMissingDialog } from "./send-missing-dialog";
import { BlastContentPreviewDialog } from "./blast-content-preview-dialog";
import { emailBlastGet, emailBlastSend, EmailBlastApiError } from "../lib/api-client";
import type { EmailBlastAudienceCountResponse, EmailBlastRecipientRow, EmailBlastRow, EmailBlastStatus } from "../lib/types";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DESIGNS } from "@/industries/education-consultancy/features/email-templates/lib/templates";
import { EMPTY_TREE } from "@/lib/filters/types";
import { SchedulePicker } from "./schedule-picker";
import { AudienceWords } from "./audience-words";
import { goesOutLabel, timeZoneLabel, toCompanyLocal, wallClockLabel } from "../lib/company-time";
import { PageTitle } from "@/components/ui/page-title";
import { StatusDot, type StatusDotTone } from "@/components/ui/status-dot";
import { formatDateTime } from "@/lib/date";
import { StatTile, StatTileRow } from "@/components/ui/stat-tile";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

interface BlastDetailProps {
  blast: EmailBlastRow;
  canSendEmail: boolean;
  onRefresh: () => void;
  designs: boolean;
  timeZone: string;
}

const STATUS_TONE: Record<EmailBlastStatus, StatusDotTone> = {
  draft: "neutral",
  scheduled: "info",
  queued: "info",
  sending: "warning",
  throttled: "warning",
  sent: "success",
  partially_failed: "danger",
  failed: "danger",
  cancelled: "danger",
};

const POLLING_STATUSES = new Set<EmailBlastStatus>(["queued", "sending", "scheduled", "throttled"]);
// A scheduled campaign has its own buttons (Change time, Cancel and edit).
const CANCELLABLE_STATUSES = new Set<EmailBlastStatus>(["queued", "sending", "throttled"]);
const POLL_INTERVAL_MS = 4000;
const SCHEDULED_POLL_INTERVAL_MS = 30_000;
const RECIPIENTS_PAGE_SIZE = 50;

const RECIPIENT_STATUS_TONE: Record<string, StatusDotTone> = {
  queued: "neutral",
  sending: "warning",
  sent: "info",
  bounced: "danger",
  complained: "danger",
  delivered: "success",
  failed: "danger",
  suppressed: "neutral",
  cancelled: "danger",
};

export function BlastDetail({ blast, canSendEmail, onRefresh, designs, timeZone }: BlastDetailProps) {
  const [cancelling, setCancelling] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [missingOpen, setMissingOpen] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const [recipients, setRecipients] = useState<EmailBlastRecipientRow[]>([]);
  const [recipientsPage, setRecipientsPage] = useState(1);
  const [recipientsTotalPages, setRecipientsTotalPages] = useState(1);
  const [recipientsLoading, setRecipientsLoading] = useState(false);

  const scheduled = blast.status === "scheduled";
  // Failed before any email existed: there is nothing to count, only a reason.
  const notSent = blast.status === "failed" && blast.recipients_total === 0;
  const [audience, setAudience] = useState<number | null>(null);
  const [changingTime, setChangingTime] = useState(false);
  const [sendAt, setSendAt] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!scheduled) return;
    emailBlastSend<EmailBlastAudienceCountResponse>(`/api/v1/email-blasts/${blast.id}/audience-count`, "POST", { audience_filter: blast.audience_filter ?? EMPTY_TREE })
      .then((r) => setAudience(r.sendable))
      .catch(() => void 0);
    // The filter cannot change while scheduled, so once per campaign is enough.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scheduled, blast.id]);

  /** POST moves it to the picked time; DELETE puts it back to draft (the page then shows the composer). */
  async function changeSchedule(method: "POST" | "DELETE") {
    setBusy(true);
    try {
      await emailBlastSend(`/api/v1/email-blasts/${blast.id}/schedule`, method, method === "POST" ? { send_at_local: sendAt } : undefined);
      toast.success(method === "POST" ? "Time changed." : "Back to draft.");
      setChangingTime(false);
    } catch (e) {
      toast.error(e instanceof EmailBlastApiError ? e.message : "Couldn't change the schedule. Try again.");
    } finally {
      setBusy(false);
      onRefresh();
    }
  }

  /** Back to draft (the page then shows the composer). Only offered when nobody got it. */
  async function reopen() {
    setBusy(true);
    try {
      await emailBlastSend(`/api/v1/email-blasts/${blast.id}/reopen`, "POST");
    } catch (e) {
      toast.error(e instanceof EmailBlastApiError ? e.message : "Couldn't open the campaign. Try again.");
    } finally {
      setBusy(false);
      onRefresh();
    }
  }

  const loadRecipients = useCallback(
    async (page: number) => {
      setRecipientsLoading(true);
      try {
        const { data, meta } = await emailBlastGet<EmailBlastRecipientRow[]>(
          `/api/v1/email-blasts/${blast.id}/messages?page=${page}&pageSize=${RECIPIENTS_PAGE_SIZE}`
        );
        setRecipients(data);
        setRecipientsTotalPages(meta?.totalPages ?? 1);
      } catch (e) {
        toast.error(e instanceof EmailBlastApiError ? e.message : "Couldn't load recipients. Try again.");
      } finally {
        setRecipientsLoading(false);
      }
    },
    [blast.id]
  );

  useEffect(() => {
    if (!scheduled) loadRecipients(recipientsPage);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recipientsPage, blast.id, scheduled]);

  useEffect(() => {
    setRecipientsPage(1);
  }, [blast.id]);

  useEffect(() => {
    if (!POLLING_STATUSES.has(blast.status)) return;
    // Slowly while waiting for its time; quickly once it is due or sending. Re-evaluated after every refresh.
    const waiting = blast.status === "scheduled" && !!blast.scheduled_for && new Date(blast.scheduled_for).getTime() > Date.now();
    pollRef.current = setInterval(() => {
      onRefresh();
      if (blast.status !== "scheduled") loadRecipients(recipientsPage);
    }, waiting ? SCHEDULED_POLL_INTERVAL_MS : POLL_INTERVAL_MS);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [blast, onRefresh, loadRecipients, recipientsPage]);

  async function handleCancel() {
    setCancelling(true);
    try {
      await emailBlastSend(`/api/v1/email-blasts/${blast.id}/cancel`, "POST");
      toast.success("Campaign canceled.");
      onRefresh();
    } catch (e) {
      toast.error(e instanceof EmailBlastApiError ? e.message : "Couldn't cancel campaign. Try again.");
    } finally {
      setCancelling(false);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-start justify-between">
        <div>
          <div className="flex items-center gap-2">
            <PageTitle>{blast.name}</PageTitle>
            <StatusDot tone={STATUS_TONE[blast.status]}>{notSent ? "Not sent" : blast.status.replace(/_/g, " ")}</StatusDot>
          </div>
          <div className="mt-1 flex items-center gap-2">
            <p className="max-w-xl truncate text-sm text-muted-foreground">{blast.subject_template}</p>
            <button
              type="button"
              onClick={() => setPreviewOpen(true)}
              className="shrink-0 text-xs font-medium text-primary underline-offset-2 hover:underline"
            >
              Preview email
            </button>
          </div>
          {scheduled && <AudienceWords tree={blast.audience_filter} />}
          {designs && (
            <p className="mt-1 text-xs text-muted-foreground">Design: {DESIGNS.find((d) => d.id === blast.design?.design)?.name ?? "Own HTML"}</p>
          )}
        </div>
        {canSendEmail && (blast.status === "sent" || blast.status === "partially_failed" || (blast.status === "failed" && !notSent)) && (
          <Button variant="outline" onClick={() => setMissingOpen(true)}>
            Send to missing people
          </Button>
        )}
        {canSendEmail && CANCELLABLE_STATUSES.has(blast.status) && (
          <Button variant="destructive" onClick={handleCancel} disabled={cancelling}>
            {cancelling ? "Cancelling…" : "Cancel campaign"}
          </Button>
        )}
      </div>

      {missingOpen && <SendMissingDialog blastId={blast.id} onClose={() => setMissingOpen(false)} onSent={onRefresh} />}

      <BlastContentPreviewDialog open={previewOpen} onOpenChange={setPreviewOpen} blastId={blast.id} pending={scheduled || notSent} />

      {blast.status === "throttled" && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">
          Daily send cap reached — {blast.recipients_sent} of {blast.recipients_total} sent so far. The rest will resume automatically once
          the cap resets (next UTC midnight).
        </div>
      )}

      {!notSent && !scheduled && blast.failure_reason && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800">{blast.failure_reason}</div>
      )}

      {scheduled && blast.scheduled_for && (
        <div className="flex flex-col gap-3 rounded-md border p-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-semibold">Goes out {goesOutLabel(blast.scheduled_for, timeZone)}</p>
            <p className="text-xs text-muted-foreground">
              {[
                timeZoneLabel(timeZone),
                audience !== null ? `about ${audience} people` : null,
                blast.scheduled_by_name ? `scheduled by ${blast.scheduled_by_name}` : null,
              ].filter(Boolean).join(" · ")}
            </p>
          </div>
          {canSendEmail && (
            <div className="flex flex-wrap gap-2">
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setSendAt(toCompanyLocal(blast.scheduled_for!, timeZone));
                  setChangingTime(true);
                }}
              >
                Change time
              </Button>
              <Button variant="outline" disabled={busy} onClick={() => changeSchedule("DELETE")}>
                Cancel and edit
              </Button>
            </div>
          )}
        </div>
      )}

      {notSent && (
        <div className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
          <p>{blast.failure_reason ?? "This campaign was not sent."}</p>
          {canSendEmail && (
            <Button variant="outline" size="sm" className="mt-2 text-foreground" disabled={busy} onClick={reopen}>
              Edit and try again
            </Button>
          )}
        </div>
      )}

      <Dialog open={changingTime} onOpenChange={setChangingTime}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Change time</DialogTitle>
            <DialogDescription>Pick when this campaign goes out.</DialogDescription>
          </DialogHeader>
          <SchedulePicker value={sendAt} onChange={setSendAt} timeZone={timeZone} />
          <DialogFooter>
            <Button variant="outline" onClick={() => setChangingTime(false)} disabled={busy}>
              Close
            </Button>
            <Button onClick={() => changeSchedule("POST")} disabled={busy || !sendAt}>
              {sendAt ? `Schedule for ${wallClockLabel(sendAt)}` : "Schedule"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {!scheduled && !notSent && (
      <>
      <StatTileRow>
        <StatTile label="Total" value={blast.recipients_total} />
        <StatTile label="Sent" value={blast.recipients_sent} />
        <StatTile label="Failed" value={blast.recipients_failed} />
        <StatTile label="Suppressed" value={blast.recipients_suppressed} />
      </StatTileRow>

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
                <TableHead>Email</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Sent at</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {recipients.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>{r.to_email}</TableCell>
                  <TableCell>
                    <StatusDot tone={RECIPIENT_STATUS_TONE[r.status] ?? "neutral"}>{r.status.replace(/_/g, " ")}</StatusDot>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{r.error_message ?? r.error_code ?? "—"}</TableCell>
                  <TableCell className="text-muted-foreground">{r.sent_at ? formatDateTime(r.sent_at, timeZone) : "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </div>
      </>
      )}
    </div>
  );
}
