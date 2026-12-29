"use client";

// The list both Grow campaign pages share (Email campaigns and SMS, EDGEX-321): filters, search, rows, "…" menu and dialogs.
import { useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useConfirm } from "@/components/ui/confirm-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { ListBox } from "@/components/ui/list-row";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusDot, type StatusDotTone } from "@/components/ui/status-dot";
import { DotsThreeIcon, MagnifyingGlassIcon, PencilSimpleIcon, TrashIcon } from "@/components/icons";
import { formatDate } from "@/lib/date";
import type { CampaignFilter, useCampaignList } from "../lib/use-campaign-list";
import type { EmailBlastStatus } from "../lib/types";

export interface ListedCampaign {
  id: string;
  name: string;
  status: EmailBlastStatus;
  recipients_total: number;
  recipients_sent: number;
  recipients_suppressed: number;
  scheduled_for: string | null;
  started_at: string | null;
  completed_at: string | null;
  updated_at: string;
}

const STATUS: Record<EmailBlastStatus, { word: string; tone: StatusDotTone }> = {
  draft: { word: "Draft", tone: "neutral" },
  scheduled: { word: "Scheduled", tone: "info" },
  queued: { word: "Waiting to send", tone: "info" },
  sending: { word: "Sending", tone: "warning" },
  throttled: { word: "Sending, daily limit reached", tone: "warning" },
  sent: { word: "Sent", tone: "success" },
  partially_failed: { word: "Some failed", tone: "danger" },
  failed: { word: "Not sent", tone: "danger" },
  cancelled: { word: "Cancelled", tone: "neutral" },
};

/** While it can still be sending, nothing may be deleted; a scheduled one is cancelled on its own page first. */
const NO_MENU = new Set<EmailBlastStatus>(["scheduled", "queued", "sending", "throttled"]);

export interface RowFacts {
  timeZone: string;
  /** When a scheduled campaign goes out, ready to read. */
  goesOut?: string;
  zoneName?: string;
  /** A scheduled campaign's people (and credits). */
  people?: string;
  peopleNote?: string;
  /** Why a campaign was not sent. */
  reason?: string | null;
}

function Cell({ main, note, children, className }: { main: ReactNode; note?: ReactNode; children?: ReactNode; className?: string }) {
  return (
    <div className={`min-w-0 text-[13px] [overflow-wrap:anywhere] ${className}`}>
      <span className="font-medium tabular-nums @min-[720px]/list:block">{main}</span>
      {note ? <span className="text-xs text-muted-foreground before:mx-1 before:content-['·'] @min-[720px]/list:block @min-[720px]/list:before:hidden">{note}</span> : null}
      {children}
    </div>
  );
}

function middleCell(b: ListedCampaign, facts: RowFacts, className: string) {
  if (b.status === "scheduled") return <Cell className={className} main={facts.people ?? "Counting people…"} note={facts.peopleNote} />;
  if (b.status === "failed" && b.recipients_total === 0) return <Cell className={className} main={facts.reason || "It was not sent"} />;
  if (b.status === "draft") return <Cell className={className} main="No people yet" />;
  if (b.recipients_total === 0) {
    const counting = b.status === "queued" || b.status === "sending" || b.status === "throttled";
    return <Cell className={className} main={counting ? "Counting people…" : "Nobody got it"} />;
  }
  return (
    <Cell className={className} main={`${b.recipients_sent.toLocaleString("en-US")} of ${b.recipients_total.toLocaleString("en-US")} sent`} note={b.recipients_suppressed > 0 ? <span title="On the do-not-contact list">{b.recipients_suppressed} left out</span> : undefined}>
      <span aria-hidden className="mt-1.5 block h-1 max-w-[210px] overflow-hidden rounded-full bg-[#eeeff1]">
        <span className="block h-full bg-green-600" style={{ width: `${Math.min(100, (b.recipients_sent / b.recipients_total) * 100)}%` }} />
      </span>
    </Cell>
  );
}

function whenCell(b: ListedCampaign, facts: RowFacts, className: string) {
  const day = (iso: string) => formatDate(iso, facts.timeZone);
  if (b.status === "scheduled") return <Cell className={className} main={facts.goesOut ?? "Scheduled"} note={facts.zoneName ? `Goes out, ${facts.zoneName}` : "Goes out"} />;
  if (b.status === "draft") return <Cell className={className} main={day(b.updated_at)} note="Last changed" />;
  if (b.status === "failed" && b.recipients_total === 0) return <Cell className={className} main={day(b.scheduled_for ?? b.updated_at)} note={b.scheduled_for ? "Was due" : "Tried"} />;
  if (b.status === "cancelled") return <Cell className={className} main={day(b.updated_at)} note="Cancelled" />;
  if (b.status === "failed") return <Cell className={className} main={day(b.completed_at ?? b.updated_at)} note="Tried" />;
  if (b.completed_at) return <Cell className={className} main={day(b.completed_at)} note="Sent" />;
  return <Cell className={className} main={day(b.started_at ?? b.updated_at)} note="Started" />;
}

export function CampaignRow({ campaign: b, path, picture, words, facts, onRename, onDelete, onFix, busy, index }: {
  campaign: ListedCampaign;
  /** "/email-campaigns" or "/sms". */
  path: string;
  picture: ReactNode;
  /** The first line of the message. */
  words: string;
  facts: RowFacts;
  onRename: () => void;
  onDelete: () => void;
  /** Email only: a campaign nobody got goes back to draft. Without it such a row says "View". */
  onFix?: () => void;
  busy?: boolean;
  index: number;
}) {
  const href = `${path}/${b.id}`;
  const fixable = !!onFix && b.status === "failed" && b.recipients_total === 0;
  const status = STATUS[b.status];
  return (
    <div
      data-testid="campaign-row"
      style={{ animationDelay: `${Math.min(index % 20, 10) * 28}ms` }}
      className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1 p-3.5 transition-colors hover:bg-[#fbfbfb] motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1 motion-safe:fill-mode-backwards @min-[720px]/list:flex @min-[720px]/list:items-center @min-[720px]/list:gap-3.5 @min-[720px]/list:px-4 @min-[720px]/list:py-3"
    >
      {picture}
      <div className="col-span-2 col-start-2 mb-1 min-w-0 @min-[720px]/list:mb-0 @min-[720px]/list:flex-[1.5_1_0]">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">
            <Link href={href} className="hover:underline">{b.name}</Link>
          </h3>
          <StatusDot tone={status.tone}>{status.word}</StatusDot>
        </div>
        <p className="truncate text-[13px] text-muted-foreground">{words.trim() || "Nothing written yet"}</p>
      </div>
      {middleCell(b, facts, "col-span-2 col-start-1 row-start-2 @min-[720px]/list:flex-[1_1_0]")}
      {whenCell(b, facts, "col-span-2 col-start-1 row-start-3 @min-[720px]/list:flex-[.8_1_0]")}
      <div className="col-start-3 row-span-2 row-start-2 flex shrink-0 items-center justify-end gap-1 self-end @min-[720px]/list:min-w-[132px] @min-[720px]/list:self-center">
        {fixable ? (
          <Button size="sm" variant="outline" disabled={busy} onClick={onFix}>Fix</Button>
        ) : (
          <Button size="sm" variant="outline" asChild>
            <Link href={href}>{b.status === "draft" ? "Continue" : "View"}</Link>
          </Button>
        )}
        {NO_MENU.has(b.status) ? (
          <span aria-hidden className="w-8" />
        ) : (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="icon" variant="ghost" className="h-8 w-8" disabled={busy} aria-label={`More actions for ${b.name}`}>
                <DotsThreeIcon className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {b.status === "draft" && (
                <DropdownMenuItem onClick={onRename}>
                  <PencilSimpleIcon className="mr-2 h-3.5 w-3.5" />
                  Rename
                </DropdownMenuItem>
              )}
              <DropdownMenuItem variant="destructive" onClick={onDelete}>
                <TrashIcon className="mr-2 h-3.5 w-3.5" />
                Delete
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </div>
  );
}

/** One box for a name: used to create a campaign and to rename one. Nothing is saved until the button is pressed. */
function NameForm({ initial, submitLabel, onSubmit, onCancel }: { initial: string; submitLabel: string; onSubmit: (name: string) => Promise<boolean>; onCancel: () => void }) {
  const [name, setName] = useState(initial);
  const [busy, setBusy] = useState(false);
  // State lags a fast second click; the ref does not. It stays set after success, while the next page opens.
  const sent = useRef(false);
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={async (e) => {
        e.preventDefault();
        if (!name.trim() || sent.current) return;
        sent.current = true;
        setBusy(true);
        if (!(await onSubmit(name.trim()))) {
          sent.current = false;
          setBusy(false);
        }
      }}
    >
      <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={200} autoFocus aria-label="Name" placeholder="For example: January intake" autoComplete="off" />
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onCancel}>Cancel</Button>
        <Button type="submit" disabled={busy || !name.trim()}>{submitLabel}</Button>
      </DialogFooter>
    </form>
  );
}

export function NewCampaignDialog({ open, onClose, onCreate }: { open: boolean; onClose: () => void; onCreate: (name: string) => Promise<boolean> }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New campaign</DialogTitle>
          <DialogDescription>Give it a name your team will know. Only your team sees it.</DialogDescription>
        </DialogHeader>
        <NameForm initial="" submitLabel="Create" onSubmit={onCreate} onCancel={onClose} />
      </DialogContent>
    </Dialog>
  );
}

const FILTERS: { value: CampaignFilter; label: string }[] = [
  { value: "all", label: "All" },
  { value: "draft", label: "Drafts" },
  { value: "scheduled", label: "Scheduled" },
  { value: "sent", label: "Sent" },
  { value: "attention", label: "Needs a look" },
];

export function ListSkeleton() {
  return (
    <div role="status" aria-label="Loading campaigns" className="divide-y rounded-[14px] border">
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="flex items-center gap-3.5 px-4 py-3">
          <Skeleton className="h-11 w-10" />
          <div className="flex-1">
            <Skeleton className="h-3 w-2/5" />
            <Skeleton className="mt-2 h-2.5 w-3/5" />
          </div>
        </div>
      ))}
    </div>
  );
}

type List<T extends ListedCampaign> = ReturnType<typeof useCampaignList<T>>;

export function CampaignList<T extends ListedCampaign>({ list, path, send, row, emptyIcon, emptyTitle, emptyLine, onNew }: {
  list: List<T>;
  path: string;
  /** The page's own API sender (email or SMS). */
  send: (url: string, method: "POST" | "PATCH" | "DELETE", body?: unknown) => Promise<unknown>;
  row: (campaign: T) => { picture: ReactNode; words: string; facts: RowFacts };
  emptyIcon: ReactNode;
  emptyTitle: string;
  emptyLine: string;
  onNew?: () => void;
}) {
  const router = useRouter();
  const { confirm, confirmDialog } = useConfirm();
  const [renaming, setRenaming] = useState<T | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const api = `/api/v1${path === "/sms" ? "/sms/blasts" : "/email-blasts"}`;

  async function act(id: string, run: () => Promise<unknown>, failed: string): Promise<boolean> {
    setBusyId(id);
    try {
      await run();
      return true;
    } catch (e) {
      toast.error((e as Error).message || failed);
      return false;
    } finally {
      setBusyId(null);
    }
  }

  async function remove(b: T) {
    if (!(await confirm({ title: "Delete campaign?", description: `"${b.name}" will be removed. This cannot be undone.` }))) return;
    if (await act(b.id, () => send(`${api}/${b.id}`, "DELETE"), "Couldn't delete the campaign. Try again.")) {
      list.remove(b.id);
      toast.success("Campaign deleted");
    }
  }

  async function fix(b: T) {
    if (await act(b.id, () => send(`${api}/${b.id}/reopen`, "POST"), "Couldn't open the campaign. Try again.")) {
      list.patch(b.id, { status: "draft" } as Partial<T>);
      router.push(`${path}/${b.id}`);
    }
  }

  if (!list.loaded) {
    if (list.loading) {
      return (
        <div className="flex flex-col gap-3">
          <Skeleton className="h-8 w-[280px] max-w-full" />
          <ListSkeleton />
        </div>
      );
    }
    return <div role="alert" className="text-sm text-destructive">{list.error}</div>;
  }
  if (list.total === 0 && !list.filtered && !list.loading) {
    return <EmptyState icon={emptyIcon} title={emptyTitle} line={emptyLine} cta={onNew ? "New campaign" : undefined} onCta={onNew} />;
  }

  return (
    <div className="@container/list flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="max-w-full overflow-x-auto">
          <SegmentedControl
            aria-label="Filter"
            value={list.filter}
            onValueChange={(v) => list.setFilter(v as CampaignFilter)}
            items={FILTERS.map((f) => ({ ...f, count: list.summary?.counts[f.value] }))}
          />
        </div>
        <div className="relative w-full sm:w-[230px]">
          <MagnifyingGlassIcon aria-hidden className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" className="h-8 pl-8" maxLength={100} value={list.query} onChange={(e) => list.setQuery(e.target.value)} aria-label="Search campaigns" placeholder="Search campaigns" />
        </div>
      </div>

      {list.error && <div role="alert" className="text-sm text-destructive">{list.error}</div>}

      {list.items.length === 0 ? (
        list.loading ? (
          <ListSkeleton />
        ) : (
          <EmptyState icon={<MagnifyingGlassIcon />} title="Nothing found" line="Try another word or filter." cta="Clear search and filter" onCta={list.clear} />
        )
      ) : (
        <div aria-busy={list.loading} className={list.loading ? "opacity-60 transition-opacity" : undefined}>
          <ListBox raised className="[&>*:first-child]:rounded-t-[14px] [&>*:last-child]:rounded-b-[14px]">
            {list.items.map((b, index) => (
              <CampaignRow
                key={b.id}
                campaign={b}
                index={index}
                path={path}
                busy={busyId === b.id}
                onRename={() => setRenaming(b)}
                onDelete={() => remove(b)}
                onFix={path === "/sms" ? undefined : () => fix(b)}
                {...row(b)}
              />
            ))}
          </ListBox>
        </div>
      )}

      {list.total > 20 && list.items.length > 0 && (
        <div className="flex items-center justify-center gap-3 pt-1 text-[13px] text-muted-foreground">
          Showing {list.items.length} of {list.total} campaigns
          {list.hasMore && (
            <Button variant="outline" size="sm" disabled={list.loadingMore || list.loading} onClick={list.showMore}>
              Show more
            </Button>
          )}
        </div>
      )}

      <Dialog open={!!renaming} onOpenChange={(o) => !o && setRenaming(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Rename campaign</DialogTitle>
          </DialogHeader>
          {renaming && (
            <NameForm
              initial={renaming.name}
              submitLabel="Save"
              onCancel={() => setRenaming(null)}
              onSubmit={async (name) => {
                const done = await act(renaming.id, () => send(`${api}/${renaming.id}`, "PATCH", { name }), "Couldn't rename the campaign. Try again.");
                if (done) {
                  list.patch(renaming.id, { name } as Partial<T>);
                  setRenaming(null);
                  toast.success("Campaign renamed");
                }
                return done;
              }}
            />
          )}
        </DialogContent>
      </Dialog>
      {confirmDialog}
    </div>
  );
}

/** People sent to in each of the last weeks, oldest first. */
export function WeekBars({ weeks }: { weeks: number[] }) {
  const most = Math.max(1, ...weeks);
  return (
    <span role="img" aria-label={`Last ${weeks.length} weeks: ${weeks.join(", ")}`} className="flex h-[34px] items-end gap-1">
      {weeks.map((n, i) => (
        <span key={i} className={`w-[7px] rounded-[3px] ${i === weeks.length - 1 ? "bg-[#2272B4]" : "bg-[#d9e6f2]"}`} style={{ height: `${Math.max(8, (n / most) * 100)}%` }} />
      ))}
    </span>
  );
}
