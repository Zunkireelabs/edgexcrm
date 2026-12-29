"use client";

import { useCallback, useEffect, useState } from "react";
import { DotsThreeIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ListBox } from "@/components/ui/list-row";
import { toPlain } from "@/lib/email/template/to-plain";
import { toast } from "sonner";
import { useSequences, type Sequence } from "../hooks/use-sequences";
import { SequenceEditorDialog } from "./sequence-editor-dialog";
import { SequencePauseDialog } from "./sequence-pause-dialog";
import { SequenceReportDialog } from "./sequence-report-dialog";
import { BulkEnrollDialog } from "./bulk-enroll-dialog";
import { ListLoading, LoadFailed, OutreachEmpty, OUTREACH_BOX, Pill } from "./outreach-parts";
import { peopleLine, planDays, planLine } from "../lib/plan-words";
import type { OutreachChannel } from "../lib/channel";

interface SequencesManagerProps {
  isAdmin: boolean;
  industryId: string | null;
  /** The Outreach channel tab: lists only this channel's plans and creates new ones on it. Defaults to email. */
  channel?: OutreachChannel;
  /** The page's "New message plan" button was pressed. */
  creating?: boolean;
  onCreatingChange?: (creating: boolean) => void;
  onChanged?: () => void;
}

export function SequencesManager({ isAdmin, industryId, channel = "email", creating = false, onCreatingChange, onChanged }: SequencesManagerProps) {
  const { sequences, loading, error, refresh } = useSequences(channel);
  // undefined = not read (or could not be): the rows then show no numbers
  const [stats, setStats] = useState<Map<string, { gettingNow: number; replied: number }>>();
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [editingSequence, setEditingSequence] = useState<Sequence | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<Sequence | null>(null);
  // "Who should get it?" — bulk add started from a plan, with a filter picker
  const [enrollTarget, setEnrollTarget] = useState<Sequence | null>(null);
  // offered right after a plan is CREATED (not edited)
  const [justCreated, setJustCreated] = useState<{ id: string; name: string } | null>(null);
  const [reportTarget, setReportTarget] = useState<Sequence | null>(null);
  const [pauseTarget, setPauseTarget] = useState<{ sequence: Sequence; action: "pause" | "resume" } | null>(null);

  const loadStats = useCallback(async () => {
    try {
      const res = await fetch(`/api/v1/outreach/sequences/stats?channel=${channel}`);
      const json = res.ok ? await res.json() : null;
      setStats(json ? new Map((json.data as { id: string; gettingNow: number; replied: number }[]).map((s) => [s.id, s])) : undefined);
    } catch {
      setStats(undefined);
    }
  }, [channel]);
  useEffect(() => void Promise.resolve().then(loadStats), [loadStats]);

  const changed = () => {
    refresh();
    loadStats();
    onChanged?.();
  };

  const confirmArchive = async () => {
    if (!archiveTarget) return;
    const res = await fetch(`/api/v1/outreach/sequences/${archiveTarget.id}`, { method: "DELETE" });
    if (!res.ok) {
      const json = await res.json().catch(() => null);
      toast.error(json?.error?.message ?? "Couldn't archive the message plan. Try again.");
      return;
    }
    toast.success("Message plan archived");
    setArchiveTarget(null);
    changed();
  };

  const toggle = (id: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const row = (sequence: Sequence) => {
    const counted = stats?.get(sequence.id);
    const shown = open.has(sequence.id);
    return (
      <div key={sequence.id} data-testid="plan-row" className="flex flex-wrap items-center gap-x-3.5 gap-y-2 px-4 py-3.5">
        <div className="min-w-0 flex-1 basis-[260px] text-[13px] [overflow-wrap:anywhere]">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="min-w-0 text-sm font-semibold">{sequence.name}</h3>
            <Pill tone={sequence.auto_send ? "blue" : "neutral"}>{sequence.auto_send ? "Sends automatically" : "You approve each message"}</Pill>
          </div>
          <p className="text-muted-foreground">{planLine(sequence)}</p>
          {counted && <p>{peopleLine(sequence, counted)}</p>}
          {sequence.email_sequence_steps.length > 0 && (
            <button type="button" aria-expanded={shown} className="font-medium text-[#2272B4]" onClick={() => toggle(sequence.id)}>
              {shown ? "Hide the messages" : "See the messages"}
            </button>
          )}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button type="button" size="sm" variant="outline" onClick={() => setEnrollTarget(sequence)}>Add people</Button>
          {isAdmin && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`More choices for ${sequence.name}`}>
                  <DotsThreeIcon className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={() => setEditingSequence(sequence)}>Edit</DropdownMenuItem>
                <DropdownMenuItem onClick={() => setReportTarget(sequence)}>Report</DropdownMenuItem>
                <DropdownMenuItem onClick={() => setPauseTarget({ sequence, action: "pause" })}>Pause everyone</DropdownMenuItem>
                <DropdownMenuItem onClick={() => setPauseTarget({ sequence, action: "resume" })}>Resume everyone</DropdownMenuItem>
                <DropdownMenuItem variant="destructive" onClick={() => setArchiveTarget(sequence)}>Archive</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
        {shown && (
          <ol className="basis-full rounded-[10px] bg-[#fafafa] px-3.5 py-2.5 text-[13px] [overflow-wrap:anywhere]">
            {planDays(sequence.email_sequence_steps).map(({ day, step }) => {
              const words =
                step.draft_source === "ai"
                  ? "Written by AI"
                  : channel === "sms"
                    ? step.body_template.slice(0, 80)
                    : step.subject_template || toPlain(step.body_template.slice(0, 1000)).slice(0, 80);
              return (
                <li key={step.id} className="flex gap-2 py-1">
                  <span className="w-14 shrink-0 text-muted-foreground">Day {day}</span>
                  <span className="min-w-0">{words || "Not written yet"}</span>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-3 pt-2">
      {loading && sequences.length === 0 ? (
        <ListLoading />
      ) : error ? (
        <LoadFailed onRetry={changed} />
      ) : sequences.length === 0 ? (
        <OutreachEmpty title="No message plans yet" onNew={isAdmin ? () => onCreatingChange?.(true) : undefined} />
      ) : (
        <ListBox raised className={OUTREACH_BOX}>{sequences.map(row)}</ListBox>
      )}

      <SequenceEditorDialog
        open={creating || !!editingSequence}
        onOpenChange={(open) => {
          if (open) return;
          setEditingSequence(null);
          onCreatingChange?.(false);
        }}
        sequence={editingSequence}
        channel={editingSequence?.channel ?? channel}
        onSaved={(saved) => {
          changed();
          if (saved?.created) setJustCreated({ id: saved.id, name: saved.name });
        }}
        industryId={industryId}
      />

      {enrollTarget && (
        <BulkEnrollDialog
          open
          onOpenChange={(open) => {
            if (open) return;
            setEnrollTarget(null);
            changed();
          }}
          audiencePicker={{ industryId, isAdmin }}
          sourceLabel={`Add people to “${enrollTarget.name}”`}
          presetSequenceId={enrollTarget.id}
        />
      )}

      <AlertDialog open={!!justCreated} onOpenChange={(open) => !open && setJustCreated(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Who should get &ldquo;{justCreated?.name}&rdquo;?</AlertDialogTitle>
            <AlertDialogDescription>
              Your message plan is ready. Choose the leads to add now, or do it later from the leads list or the Add people button.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Skip for now</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const created = sequences.find((s) => s.id === justCreated?.id);
                if (created) setEnrollTarget(created);
                setJustCreated(null);
              }}
            >
              Choose leads
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <SequenceReportDialog sequence={reportTarget} onClose={() => setReportTarget(null)} />

      <SequencePauseDialog
        sequence={pauseTarget?.sequence ?? null}
        action={pauseTarget?.action ?? "pause"}
        onClose={() => {
          setPauseTarget(null);
          changed();
        }}
      />

      <AlertDialog open={!!archiveTarget} onOpenChange={(open) => !open && setArchiveTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive &ldquo;{archiveTarget?.name}&rdquo;?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes it from the list of message plans. People already in it keep getting its messages.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmArchive}>Archive</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
