"use client";

import { useState } from "react";
import {
  PlusIcon,
  PencilSimpleIcon,
  ArchiveIcon,
  StackIcon,
  PauseIcon,
  PlayIcon,
  UserPlusIcon,
  ChartBarIcon,
  LightningIcon,
} from "@/components/icons";
import { Card, CardContent } from "@/components/ui/card";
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
import { toast } from "sonner";
import { useSequences, type Sequence } from "../hooks/use-sequences";
import { SequenceEditorDialog } from "./sequence-editor-dialog";
import { autoEnrollPillText, autoEnrollStageNames, autoEnrollTooltip } from "../lib/stage-rule-label";
import { SequencePauseDialog } from "./sequence-pause-dialog";
import { SequenceReportDialog } from "./sequence-report-dialog";
import { BulkEnrollDialog } from "./bulk-enroll-dialog";
import { formatDate } from "../lib/format-due";
import type { OutreachChannel } from "../lib/channel";
import { describeSendWindow } from "../lib/send-window";

interface SequencesManagerProps {
  isAdmin: boolean;
  industryId: string | null;
  /** The Outreach channel tab: lists only this channel's sequences and creates new ones on it. Defaults to email. */
  channel?: OutreachChannel;
}

export function SequencesManager({ isAdmin, industryId, channel = "email" }: SequencesManagerProps) {
  const { sequences, loading, refresh } = useSequences(channel);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingSequence, setEditingSequence] = useState<Sequence | null>(null);
  const [archiveTarget, setArchiveTarget] = useState<Sequence | null>(null);
  // "Who should get it?" — bulk enroll started from a sequence, with a filter picker
  const [enrollTarget, setEnrollTarget] = useState<Sequence | null>(null);
  // offered right after a sequence is CREATED (not edited)
  const [justCreated, setJustCreated] = useState<{ id: string; name: string } | null>(null);
  const [reportTarget, setReportTarget] = useState<Sequence | null>(null);
  const [pauseTarget, setPauseTarget] = useState<{ sequence: Sequence; action: "pause" | "resume" } | null>(null);

  const openCreate = () => {
    setEditingSequence(null);
    setEditorOpen(true);
  };

  const openEdit = (sequence: Sequence) => {
    setEditingSequence(sequence);
    setEditorOpen(true);
  };

  const confirmArchive = async () => {
    if (!archiveTarget) return;
    const res = await fetch(`/api/v1/outreach/sequences/${archiveTarget.id}`, { method: "DELETE" });
    if (!res.ok) {
      const json = await res.json().catch(() => null);
      toast.error(json?.error?.message ?? "Couldn't archive sequence. Try again.");
      return;
    }
    toast.success("Sequence archived");
    setArchiveTarget(null);
    refresh();
  };

  return (
    <div className="space-y-3">
      {isAdmin && (
        <div className="flex justify-end">
          <Button type="button" size="sm" onClick={openCreate}>
            <PlusIcon className="h-3.5 w-3.5 mr-1.5" /> New sequence
          </Button>
        </div>
      )}

      {loading ? (
        <Card className="shadow-none rounded-lg py-0">
          <CardContent className="p-8 text-center text-muted-foreground">Loading sequences...</CardContent>
        </Card>
      ) : sequences.length === 0 ? (
        <Card className="shadow-none rounded-lg py-0">
          <CardContent className="p-8 text-center">
            <StackIcon className="h-8 w-8 text-muted-foreground mx-auto mb-2" />
            <p className="text-muted-foreground">
              {isAdmin ? "No sequences yet. Create one to start automating follow-ups." : "No sequences available."}
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="divide-y rounded-lg border">
          {sequences.map((sequence) => (
            <div
              key={sequence.id}
              role={isAdmin ? "button" : undefined}
              tabIndex={isAdmin ? 0 : undefined}
              onClick={isAdmin ? () => openEdit(sequence) : undefined}
              onKeyDown={
                isAdmin
                  ? (e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        openEdit(sequence);
                      }
                    }
                  : undefined
              }
              className={`flex items-center justify-between gap-4 px-4 py-3 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset ${
                isAdmin ? "cursor-pointer hover:bg-muted/40" : ""
              }`}
            >
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <p className="font-medium text-sm truncate">{sequence.name}</p>
                  {sequence.auto_send && (
                    <span className="shrink-0 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                      Auto-send
                    </span>
                  )}
                  {autoEnrollStageNames(sequence).length > 0 && (
                    <span
                      className="shrink-0 inline-flex items-center gap-0.5 rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700 dark:bg-indigo-950 dark:text-indigo-300"
                      title={autoEnrollTooltip(autoEnrollStageNames(sequence))}
                    >
                      <LightningIcon className="h-2.5 w-2.5" aria-hidden />
                      {autoEnrollPillText(autoEnrollStageNames(sequence))}
                    </span>
                  )}
                </div>
                {sequence.description && (
                  <p className="text-sm text-muted-foreground truncate">{sequence.description}</p>
                )}
                <p className="text-xs text-muted-foreground">
                  {sequence.email_sequence_steps.length} step
                  {sequence.email_sequence_steps.length === 1 ? "" : "s"} · created {formatDate(sequence.created_at)}
                  {sequence.send_window && ` · sends ${describeSendWindow(sequence.send_window)}`}
                </p>
              </div>
              <div className="shrink-0 flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={(e) => {
                    e.stopPropagation();
                    setEnrollTarget(sequence);
                  }}
                >
                  <UserPlusIcon className="h-3.5 w-3.5 mr-1.5" /> Enroll leads
                </Button>
              </div>
              {isAdmin && (
                <div className="shrink-0 flex items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      setReportTarget(sequence);
                    }}
                  >
                    <ChartBarIcon className="h-3.5 w-3.5 mr-1.5" /> Report
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      setPauseTarget({ sequence, action: "pause" });
                    }}
                  >
                    <PauseIcon className="h-3.5 w-3.5 mr-1.5" /> Pause all
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      setPauseTarget({ sequence, action: "resume" });
                    }}
                  >
                    <PlayIcon className="h-3.5 w-3.5 mr-1.5" /> Resume all
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={(e) => {
                      e.stopPropagation();
                      openEdit(sequence);
                    }}
                  >
                    <PencilSimpleIcon className="h-3.5 w-3.5 mr-1.5" /> Edit
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="text-destructive hover:text-destructive"
                    onClick={(e) => {
                      e.stopPropagation();
                      setArchiveTarget(sequence);
                    }}
                  >
                    <ArchiveIcon className="h-3.5 w-3.5 mr-1.5" /> Archive
                  </Button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      <SequenceEditorDialog
        open={editorOpen}
        onOpenChange={setEditorOpen}
        sequence={editingSequence}
        channel={editingSequence?.channel ?? channel}
        onSaved={(saved) => {
          refresh();
          if (saved?.created) setJustCreated({ id: saved.id, name: saved.name });
        }}
        industryId={industryId}
      />

      {enrollTarget && (
        <BulkEnrollDialog
          open
          onOpenChange={(open) => !open && setEnrollTarget(null)}
          audiencePicker={{ industryId, isAdmin }}
          sourceLabel={`Enroll leads in “${enrollTarget.name}”`}
          presetSequenceId={enrollTarget.id}
        />
      )}

      <AlertDialog open={!!justCreated} onOpenChange={(open) => !open && setJustCreated(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Who should get &ldquo;{justCreated?.name}&rdquo;?</AlertDialogTitle>
            <AlertDialogDescription>
              Your sequence is ready. Pick the leads to enroll now, or do it later from the leads list or the Enroll leads button.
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
        onClose={() => setPauseTarget(null)}
      />

      <AlertDialog open={!!archiveTarget} onOpenChange={(open) => !open && setArchiveTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive &ldquo;{archiveTarget?.name}&rdquo;?</AlertDialogTitle>
            <AlertDialogDescription>
              This removes it from the sequence picker. Leads already enrolled keep running their cadence.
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
