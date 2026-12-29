"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { CheckIcon, DotsThreeIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { EmptyState } from "@/components/ui/empty-state";
import { ListBox } from "@/components/ui/list-row";
import { toPlain } from "@/lib/email/template/to-plain";
import { goesOutLabel } from "@/industries/_shared/features/email-campaigns/lib/company-time";
import { DraftReviewPanel } from "./draft-review-panel";
import { SmsDraftReviewPanel } from "./sms-draft-review-panel";
import { BulkDraftDialog, type BulkDraftAction, type BulkDraftSelection } from "./bulk-draft-dialog";
import { ListLoading, LoadFailed, OutreachEmpty, OUTREACH_BOX, Pill } from "./outreach-parts";
import { dueLabel } from "../lib/due-label";
import type { OutreachChannel } from "../lib/channel";
import type { NeedsGroup } from "../lib/draft-scope";
import type { OutreachSummary } from "../hooks/use-outreach-summary";

export interface Draft {
  id: string;
  lead_id: string;
  step_order: number;
  due_at: string;
  subject: string;
  body_html: string;
  status: "pending" | "sent" | "skipped";
  draft_source: "template" | "ai";
  /** 'email' | 'sms' (migration 274). For an SMS draft body_html is the plain-text message and subject is ''. */
  channel?: "email" | "sms" | null;
  // Set when the rep scheduled an EdgeX send for this draft (Schedule send). `scheduled_error` explains
  // a scheduled send that did NOT go out.
  scheduled_send_at?: string | null;
  scheduled_error?: string | null;
  leads: { first_name: string | null; last_name: string | null; email: string | null; phone?: string | null } | null;
  sequence_enrollments: {
    sequence_id: string;
    status: string;
    email_sequences: { name: string; auto_send?: boolean; email_sequence_steps?: { count: number }[] } | null;
  } | null;
}

interface TodayWorklistProps {
  isAdmin: boolean;
  channel?: OutreachChannel;
  timeZone?: string;
  summary?: OutreachSummary | null;
  /** Something was sent, skipped or planned: the numbers on top need reading again. */
  onChanged?: () => void;
  onNewPlan?: () => void;
}

const PAGE_SIZE = 50;
const n = (value: number) => value.toLocaleString("en-US");

/** The first words of a message as plain text. Cut before converting, so a huge message costs nothing extra. */
function preview(body: string, isSms: boolean): string {
  const text = isSms ? body : toPlain(body.slice(0, 4000)).replace(/<[^>]*$/, "");
  return text.slice(0, 300).trim();
}

interface BulkJob {
  action: BulkDraftAction;
  selection: BulkDraftSelection;
  count: number;
}

// The "To send" list: the messages a person has to send ("you"), the ones EdgeX sends by itself ("edgex"), or the ones that
// could not be sent ("failed"). PAGED (50 at a
// time, with a true total). Ticking every row on the page offers "select all N", and the bulk bar then acts on ALL of them
// (the server resolves the same group the list shows). Send always asks first, also for one message.
export function TodayWorklist({ isAdmin, channel = "email", timeZone = "Asia/Kathmandu", summary, onChanged, onNewPlan }: TodayWorklistProps) {
  const [needs, setNeeds] = useState<NeedsGroup>("you");
  const [showLater, setShowLater] = useState(false);
  const [page, setPage] = useState(1);
  const [loaded, setLoaded] = useState<{ key: string; drafts: Draft[]; total: number; totalPages: number; failed: boolean } | null>(null);
  const [activeDraft, setActiveDraft] = useState<Draft | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [allMatching, setAllMatching] = useState(false);
  const [job, setJob] = useState<BulkJob | null>(null);
  const [capability, setCapability] = useState({ enabled: false, sandbox: true, smsEnabled: false, smsSandbox: true });
  const latest = useRef(0);
  const isSms = channel === "sms";
  const due = showLater ? "all" : "today";
  const key = `${needs} ${due} ${page}`;

  const load = useCallback(async () => {
    const mine = ++latest.current;
    try {
      const res = await fetch(`/api/v1/outreach/drafts?due=${due}&page=${page}&pageSize=${PAGE_SIZE}&channel=${channel}&needs=${needs}`);
      if (!res.ok) throw new Error();
      const json = await res.json();
      if (mine !== latest.current) return;
      const drafts: Draft[] = json.data ?? [];
      const totalPages: number = json.meta?.totalPages ?? 1;
      // a page past the end (after bulk skips emptied it) steps back to the last real one
      if (drafts.length === 0 && page > 1) return setPage(Math.max(1, Math.min(totalPages, page - 1)));
      setLoaded({ key: `${needs} ${due} ${page}`, drafts, total: json.meta?.total ?? drafts.length, totalPages, failed: false });
    } catch {
      if (mine === latest.current) setLoaded({ key: `${needs} ${due} ${page}`, drafts: [], total: 0, totalPages: 1, failed: true });
    }
  }, [channel, needs, due, page]);

  useEffect(() => void Promise.resolve().then(load), [load]);

  // Can EdgeX send? Decides whether Send / Schedule are offered, and whether the sandbox warning shows.
  useEffect(() => {
    let cancelled = false;
    fetch("/api/v1/outreach/send-capability")
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!cancelled && json?.data) {
          setCapability({
            enabled: json.data.enabled === true,
            sandbox: json.data.sandbox !== false,
            smsEnabled: json.data.sms?.enabled === true,
            smsSandbox: json.data.sms?.sandbox !== false,
          });
        }
      })
      .catch(() => void 0);
    return () => {
      cancelled = true;
    };
  }, []);

  const loading = loaded?.key !== key;
  const drafts = loaded?.drafts ?? [];
  const total = loaded?.total ?? 0;
  const totalPages = loaded?.totalPages ?? 1;
  const canSend = isSms ? capability.smsEnabled : capability.enabled;

  const clearSelection = () => {
    setSelected(new Set());
    setAllMatching(false);
  };
  const show = (next: { needs?: NeedsGroup; later?: boolean; page?: number }) => {
    if (next.needs) setNeeds(next.needs);
    if (next.later !== undefined) setShowLater(next.later);
    setPage(next.page ?? 1);
    clearSelection();
  };
  const refresh = () => {
    load();
    onChanged?.();
  };

  const removeDraft = (id: string) => {
    setLoaded((prev) => prev && { ...prev, drafts: prev.drafts.filter((d) => d.id !== id), total: prev.total - 1 });
    setSelected((prev) => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
    setActiveDraft(null);
    refresh(); // the total and the page behind it move up
  };

  const updateDraft = (updated: Draft) => {
    setActiveDraft((prev) => (prev && prev.id === updated.id ? { ...prev, ...updated } : prev));
    refresh(); // planning a time moves a message to the other group
  };

  const pageIds = drafts.map((d) => d.id);
  const allPageSelected = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const selectedCount = allMatching ? total : selected.size;
  const what = needs === "failed" ? "that could not be sent" : needs === "edgex" ? "going out by itself" : showLater ? "waiting" : "to send";

  const toggleOne = (id: string, checked: boolean) => {
    setAllMatching(false);
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const bulk = (action: BulkDraftAction) =>
    setJob({
      action,
      count: selectedCount,
      selection: allMatching ? { mode: "all", due, channel, needs } : { mode: "ids", ids: [...selected] },
    });
  const one = (action: BulkDraftAction, id: string) => setJob({ action, count: 1, selection: { mode: "ids", ids: [id] } });

  const row = (draft: Draft) => {
    const name = [draft.leads?.first_name, draft.leads?.last_name].filter(Boolean).join(" ") || "Unknown lead";
    const plan = draft.sequence_enrollments?.email_sequences;
    const messages = plan?.email_sequence_steps?.[0]?.count ?? 0;
    const when = dueLabel(draft.due_at, timeZone);
    // A failed message: only a plan that sends automatically tries again (at due_at, which the runner pushes on).
    const days = when.text === "Tomorrow" ? "tomorrow" : when.late || when.text === "Today" ? "today" : when.text.toLowerCase();
    const retry = draft.scheduled_error && plan?.auto_send && canSend ? `Tries again ${days}` : null;
    const text = preview(draft.body_html ?? "", isSms);
    const sendable = canSend && !!text && (isSms || !!draft.subject?.trim());
    return (
      <div key={draft.id} data-testid="draft-row" className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-x-3.5 gap-y-2 px-4 py-3.5 @min-[640px]/list:flex">
        <Checkbox
          className="mt-0.5"
          checked={allMatching || selected.has(draft.id)}
          onCheckedChange={(c) => toggleOne(draft.id, c === true)}
          aria-label={`Select ${name}`}
        />
        <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="min-w-0 text-sm font-semibold">{name}</h3>
            {/* a planned message runs on its planned time, so its due date says nothing */}
            {draft.scheduled_error
              ? retry && <Pill>{retry}</Pill>
              : !(needs === "edgex" && draft.scheduled_send_at) && <Pill tone={when.late ? "red" : "neutral"}>{when.text}</Pill>}
            {needs === "edgex" && (
              <Pill tone="blue">{draft.scheduled_send_at ? `Goes out ${goesOutLabel(draft.scheduled_send_at, timeZone)}` : "Sends automatically"}</Pill>
            )}
          </div>
          <p className="text-[13px] text-muted-foreground">
            {plan?.name ?? "Message plan"}, message {draft.step_order}
            {messages >= draft.step_order ? ` of ${messages}` : ""}
          </p>
          <div className="mt-2 max-w-[640px] rounded-[10px] bg-[#fafafa] px-3.5 py-2 text-[13px]">
            {!isSms && <p className={draft.subject?.trim() ? "font-medium" : "text-muted-foreground"}>{draft.subject?.trim() || "No subject yet"}</p>}
            <p className={`line-clamp-2 whitespace-pre-line ${text ? "text-[#4b4f55]" : "text-muted-foreground"}`}>{text || "Not written yet"}</p>
          </div>
          {draft.scheduled_error && <p className="mt-1.5 text-[13px] text-destructive">Not sent: {draft.scheduled_error}</p>}
        </div>
        <div className="col-start-2 flex shrink-0 items-center gap-2 self-center">
          {needs !== "edgex" && sendable && (
            <Button size="sm" variant="outline" aria-label={`Send to ${name}`} onClick={() => one("send", draft.id)}>
              Send
            </Button>
          )}
          <Button size="sm" variant="outline" aria-label={`${canSend ? "Edit" : "Open"} the message for ${name}`} onClick={() => setActiveDraft(draft)}>
            {canSend ? "Edit" : "Open"}
          </Button>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`More choices for ${name}`}>
                <DotsThreeIcon className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {sendable && <DropdownMenuItem onClick={() => one("schedule", draft.id)}>Schedule</DropdownMenuItem>}
              <DropdownMenuItem onClick={() => one("skip", draft.id)}>Skip</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </div>
    );
  };

  return (
    <div className="@container/list flex flex-col gap-3 pt-2">
      {needs !== "you" && (
        <button type="button" className="self-start text-sm font-medium text-[#2272B4]" onClick={() => show({ needs: "you" })}>
          Back to messages for you
        </button>
      )}

      {selectedCount > 0 ? (
        <div className="flex flex-col gap-2" role="region" aria-label="Bulk actions">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold">{n(selectedCount)} selected</span>
            {canSend && (
              <>
                <Button type="button" size="sm" onClick={() => bulk("send")}>Send {n(selectedCount)}</Button>
                <Button type="button" size="sm" variant="outline" onClick={() => bulk("schedule")}>Schedule</Button>
              </>
            )}
            <Button type="button" size="sm" variant="outline" onClick={() => bulk("skip")}>Skip</Button>
            <Button type="button" size="sm" variant="ghost" onClick={clearSelection}>Clear</Button>
          </div>
          {allPageSelected && !allMatching && total > drafts.length && (
            <p className="text-xs text-muted-foreground">
              All {drafts.length} on this page are selected.{" "}
              <button type="button" className="font-medium text-[#2272B4] underline" onClick={() => setAllMatching(true)}>
                Select all {n(total)} {what}
              </button>
            </p>
          )}
          {allMatching && <p className="text-xs text-muted-foreground">All {n(total)} {what} are selected, across every page.</p>}
        </div>
      ) : (
        drafts.length > 0 && (
          <p className="text-sm text-muted-foreground">
            {needs === "failed"
              ? "These could not be sent. Read why, then send again or skip."
              : needs === "edgex"
              ? "EdgeX sends these by itself."
              : canSend
                ? "Read it, then press Send. Tick a few to send them together."
                : "Open a message, copy it, send it, then mark it sent."}
          </p>
        )
      )}

      {!loaded?.failed && drafts.length === 0 && (loading || (summary === undefined && needs === "you")) ? (
        <ListLoading />
      ) : loaded?.failed ? (
        <LoadFailed onRetry={load} />
      ) : drafts.length === 0 ? (
        needs === "you" && !showLater ? (
          summary?.people.all === 0 ? (
            <OutreachEmpty title="Nothing to send" onNew={onNewPlan} />
          ) : (
            <EmptyState icon={<CheckIcon />} title="Nothing to send" line="You're all caught up." />
          )
        ) : (
          <EmptyState icon={<DotsThreeIcon />} title="Nothing here" line="No messages are waiting." />
        )
      ) : (
        <div aria-busy={loading} className={loading ? "opacity-60 transition-opacity" : undefined}>
          <ListBox raised className={OUTREACH_BOX}>
            <label className="flex items-center gap-3.5 px-4 py-2 text-xs text-muted-foreground">
              <Checkbox
                checked={allPageSelected}
                onCheckedChange={(c) => {
                  setAllMatching(false);
                  setSelected(c === true ? new Set(pageIds) : new Set());
                }}
                aria-label="Select all on this page"
              />
              Select this page
            </label>
            {drafts.map(row)}
          </ListBox>
        </div>
      )}

      {totalPages > 1 && (
        <div className="flex items-center justify-between">
          <p className="text-xs text-muted-foreground">Page {page} of {n(totalPages)}</p>
          <div className="flex gap-1.5">
            <Button type="button" size="sm" variant="outline" disabled={page <= 1 || loading} onClick={() => show({ page: page - 1 })}>Previous</Button>
            <Button type="button" size="sm" variant="outline" disabled={page >= totalPages || loading} onClick={() => show({ page: page + 1 })}>Next</Button>
          </div>
        </div>
      )}

      {needs === "you" && summary && summary.edgexDue > 0 && (
        <p className="text-sm text-muted-foreground">
          EdgeX sends {n(summary.edgexDue)} more by itself today{summary.edgexLate > 0 ? `, ${n(summary.edgexLate)} ${summary.edgexLate === 1 ? "is" : "are"} late` : ""}.{" "}
          <button type="button" className="font-medium text-[#2272B4]" aria-label="Show the automatic messages" onClick={() => show({ needs: "edgex" })}>Show</button>
        </p>
      )}
      {needs === "you" && summary && summary.failed > 0 && (
        <p className="text-sm text-destructive">
          {n(summary.failed)} {summary.failed === 1 ? "message" : "messages"} could not be sent.{" "}
          <button type="button" className="font-medium underline" aria-label="Show the messages that could not be sent" onClick={() => show({ needs: "failed" })}>Show</button>
        </p>
      )}
      {needs !== "failed" && (
        <button type="button" className="self-start text-sm font-medium text-muted-foreground hover:text-foreground" onClick={() => show({ later: !showLater })}>
          {showLater ? "Show only what is due" : "Show later ones too"}
        </button>
      )}

      <DraftReviewPanel
        draft={activeDraft?.channel === "sms" ? null : activeDraft}
        isAdmin={isAdmin}
        onOpenChange={(open) => !open && setActiveDraft(null)}
        onSent={removeDraft}
        onSkipped={removeDraft}
        onUpdated={updateDraft}
      />
      <SmsDraftReviewPanel
        draft={activeDraft?.channel === "sms" ? activeDraft : null}
        onOpenChange={(open) => !open && setActiveDraft(null)}
        onSent={removeDraft}
        onSkipped={removeDraft}
        onUpdated={updateDraft}
      />

      {job && (
        <BulkDraftDialog
          open
          onOpenChange={(open) => !open && setJob(null)}
          action={job.action}
          selection={job.selection}
          count={job.count}
          sandbox={isSms ? capability.smsSandbox : capability.sandbox}
          channel={channel}
          onDone={() => {
            clearSelection();
            refresh();
          }}
        />
      )}
    </div>
  );
}
