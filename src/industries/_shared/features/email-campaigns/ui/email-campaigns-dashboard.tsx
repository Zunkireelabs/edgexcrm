"use client";

// /email-campaigns — recent blasts + New blast button. Mirrors sms/ui/sms-dashboard.tsx
// minus the credits/settings/suppressions tabs (no credit ledger for email;
// suppressions and settings already exist elsewhere — email_suppressions has
// no dedicated UI yet, out of this phase's scope). Owns the only "New blast"
// entry point: POST /email-blasts creates the draft, then routes to
// /email-campaigns/[id] where blast-composer takes over.

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  CircleNotchIcon,
  EnvelopeSimpleIcon,
  DotsThreeIcon,
  PencilSimpleIcon,
  PlusIcon,
  TrashIcon,
} from "@/components/icons";
import { emailBlastGet, emailBlastSend, EmailBlastApiError } from "../lib/api-client";
import type { EmailBlastAudienceCountResponse, EmailBlastRow, EmailBlastStatus } from "../lib/types";
import { EMPTY_TREE } from "@/lib/filters/types";
import { PageTitle } from "@/components/ui/page-title";
import { StatusDot, type StatusDotTone } from "@/components/ui/status-dot";
import { formatDate, formatDateTime } from "@/lib/date";
import { EmptyState } from "@/components/ui/empty-state";
import { ListBox, ListRow } from "@/components/ui/list-row";

interface EmailCampaignsDashboardProps {
  canSendEmail: boolean;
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

/** The line under a campaign's name: when it goes out, why it did not, or how many got it. */
function detailsOf(b: EmailBlastRow, timeZone: string, audience: number | undefined): string {
  if (b.status === "scheduled" && b.scheduled_for) {
    return [`Goes out ${formatDateTime(b.scheduled_for, timeZone)}`, audience !== undefined ? `about ${audience} people` : null].filter(Boolean).join(" · ");
  }
  if (b.status === "failed" && b.recipients_total === 0) {
    const due = b.scheduled_for ? `Was due ${formatDateTime(b.scheduled_for, timeZone)}` : null;
    return [due, b.failure_reason ?? `Updated ${formatDate(b.updated_at, timeZone)}`].filter(Boolean).join(" · ");
  }
  const count = b.recipients_total > 0 ? `${b.recipients_total} recipients` : "No recipients yet";
  return b.status === "sent" && b.completed_at
    ? `${count} · Sent ${formatDate(b.completed_at, timeZone)}`
    : `${count} · Updated ${formatDate(b.updated_at, timeZone)}`;
}

export function EmailCampaignsDashboard({ canSendEmail, timeZone }: EmailCampaignsDashboardProps) {
  const router = useRouter();
  const [blasts, setBlasts] = useState<EmailBlastRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [creatingDraft, setCreatingDraft] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteDialog, setDeleteDialog] = useState<{ open: boolean; blast: EmailBlastRow | null }>({
    open: false,
    blast: null,
  });
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDialog, setRenameDialog] = useState<{ open: boolean; blast: EmailBlastRow | null; value: string }>({
    open: false,
    blast: null,
    value: "",
  });

  const [audiences, setAudiences] = useState<Record<string, number>>({});

  useEffect(() => {
    for (const b of blasts.filter((x) => x.status === "scheduled")) {
      emailBlastSend<EmailBlastAudienceCountResponse>(`/api/v1/email-blasts/${b.id}/audience-count`, "POST", { audience_filter: b.audience_filter ?? EMPTY_TREE })
        .then((r) => setAudiences((prev) => ({ ...prev, [b.id]: r.sendable })))
        .catch(() => void 0);
    }
  }, [blasts]);

  useEffect(() => {
    emailBlastGet<EmailBlastRow[]>("/api/v1/email-blasts?page=1&pageSize=20")
      .then(({ data }) => setBlasts(data))
      .catch((e: EmailBlastApiError) => setError(e.message))
      .finally(() => setLoading(false));
  }, []);

  async function handleNewBlast() {
    setCreatingDraft(true);
    try {
      const draft = await emailBlastSend<EmailBlastRow>("/api/v1/email-blasts", "POST", {
        name: "Untitled campaign",
        subject_template: " ",
        body_template: " ",
      });
      router.push(`/email-campaigns/${draft.id}`);
    } catch (e) {
      toast.error(e instanceof EmailBlastApiError ? e.message : "Couldn't create draft campaign. Try again.");
    } finally {
      setCreatingDraft(false);
    }
  }

  async function handleDelete(blast: EmailBlastRow) {
    setDeletingId(blast.id);
    try {
      await emailBlastSend(`/api/v1/email-blasts/${blast.id}`, "DELETE");
      setBlasts((prev) => prev.filter((b) => b.id !== blast.id));
      toast.success("Campaign deleted");
    } catch (e) {
      toast.error(e instanceof EmailBlastApiError ? e.message : "Couldn't delete campaign. Try again.");
    } finally {
      setDeletingId(null);
      setDeleteDialog({ open: false, blast: null });
    }
  }

  async function handleRename(blast: EmailBlastRow, name: string) {
    const trimmed = name.trim();
    if (!trimmed) return;
    setRenamingId(blast.id);
    try {
      await emailBlastSend(`/api/v1/email-blasts/${blast.id}`, "PATCH", { name: trimmed });
      setBlasts((prev) => prev.map((b) => (b.id === blast.id ? { ...b, name: trimmed } : b)));
      toast.success("Campaign renamed");
    } catch (e) {
      toast.error(e instanceof EmailBlastApiError ? e.message : "Couldn't rename campaign. Try again.");
    } finally {
      setRenamingId(null);
      setRenameDialog({ open: false, blast: null, value: "" });
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <PageTitle
        description="Send one email to many leads at once."
        count={loading ? undefined : blasts.length}
        actions={canSendEmail && (
          <Button variant="create" size="create" onClick={handleNewBlast} disabled={creatingDraft}>
            <PlusIcon />
            New campaign
          </Button>
        )}
      >
        Email campaigns
      </PageTitle>

      {error && <div className="text-sm text-destructive">{error}</div>}

      {loading ? (
        <div className="py-8 text-center text-sm text-muted-foreground">Loading campaigns…</div>
      ) : blasts.length === 0 ? (
        <EmptyState icon={<EnvelopeSimpleIcon />} title="No campaigns yet." />
      ) : (
        <ListBox>
          {blasts.map((b) => {
            const tone = STATUS_TONE[b.status];
            return (
              <ListRow
                key={b.id}
                icon={<EnvelopeSimpleIcon className="h-4 w-4" />}
                title={b.name}
                status={<StatusDot tone={tone}>{b.status === "failed" && b.recipients_total === 0 ? "Not sent" : b.status.replace(/_/g, " ")}</StatusDot>}
                details={detailsOf(b, timeZone, audiences[b.id])}
                actions={
                  <>
                  <Button size="sm" variant="ghost" asChild>
                    <Link href={`/email-campaigns/${b.id}`}>
                      {b.status === "draft" && <PencilSimpleIcon className="h-3.5 w-3.5 mr-1.5" />}
                      {b.status === "draft" ? "Edit" : "View"}
                    </Link>
                  </Button>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button size="icon" variant="ghost" className="h-8 w-8" disabled={deletingId === b.id}>
                        {deletingId === b.id ? (
                          <CircleNotchIcon className="h-4 w-4 animate-spin" />
                        ) : (
                          <DotsThreeIcon className="h-4 w-4" />
                        )}
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      {b.status === "draft" && (
                        <DropdownMenuItem
                          onClick={() => setRenameDialog({ open: true, blast: b, value: b.name })}
                        >
                          <PencilSimpleIcon className="h-3.5 w-3.5 mr-2" />
                          Rename
                        </DropdownMenuItem>
                      )}
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={() => setDeleteDialog({ open: true, blast: b })}
                      >
                        <TrashIcon className="h-3.5 w-3.5 mr-2" />
                        Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  </>
                }
              />
            );
          })}
        </ListBox>
      )}

      <Dialog
        open={deleteDialog.open}
        onOpenChange={(open) => !open && setDeleteDialog({ open: false, blast: null })}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Delete campaign</DialogTitle>
            <DialogDescription>
              Are you sure you want to delete &quot;{deleteDialog.blast?.name}&quot;? This action cannot be
              undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteDialog({ open: false, blast: null })}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={deletingId === deleteDialog.blast?.id}
              onClick={() => deleteDialog.blast && handleDelete(deleteDialog.blast)}
            >
              {deletingId === deleteDialog.blast?.id ? (
                <CircleNotchIcon className="h-4 w-4 animate-spin mr-2" />
              ) : null}
              Delete
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={renameDialog.open}
        onOpenChange={(open) => !open && setRenameDialog({ open: false, blast: null, value: "" })}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename campaign</DialogTitle>
          </DialogHeader>
          <Input
            value={renameDialog.value}
            onChange={(e) => setRenameDialog((prev) => ({ ...prev, value: e.target.value }))}
            autoFocus
          />
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setRenameDialog({ open: false, blast: null, value: "" })}
            >
              Cancel
            </Button>
            <Button
              disabled={
                !renameDialog.value.trim() || renamingId === renameDialog.blast?.id
              }
              onClick={() => renameDialog.blast && handleRename(renameDialog.blast, renameDialog.value)}
            >
              {renamingId === renameDialog.blast?.id ? (
                <CircleNotchIcon className="h-4 w-4 animate-spin mr-2" />
              ) : null}
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
