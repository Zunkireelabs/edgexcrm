"use client";

import { useRouter } from "next/navigation";
import { ArrowRightIcon, CircleDashedIcon, ClockIcon, FileTextIcon, HandshakeIcon, UserIcon } from "@/components/icons";
import type { Application, ApplicationStage } from "@/types/database";
import { formatDate } from "@/lib/date";
import { cn } from "@/lib/utils";
import { Avatar, Dot, HighlightCard, Section, SkeletonRows, ValueText, ViewAll, initialsOf } from "../../record-preview/parts";
import { EmptyRow } from "../../lead-detail/right-rail";
import { Timeline, TimelineSkeleton } from "../../record-preview/timeline";
import { TasksSection } from "../../record-preview/tasks-section";
import { daysInStage, dueLabel, pickNextTask, relativeDays } from "../../record-preview/lib/labels";
import type { FeedItem } from "../../lead-detail/lib/activity-merge";
import type { UnifiedTask } from "../../lead-detail/lib/tasks-merge";
import { EarlierNote } from "./earlier-note";
import type { ApplicationNote } from "./application-tabs";
import { formatTime } from "./application-activity-timeline";

export type ApplicationOverviewTab = "activity" | "tasks" | "notes" | "documents";

export interface ApplicationOverviewProps {
  application: Application;
  stage: ApplicationStage | null;
  feed: FeedItem[] | null;
  tasks: UnifiedTask[] | null;
  /** Files recorded against this application (null while loading). */
  documentCount: number | null;
  /** Application assignee, else the student's. */
  assigneeId: string | null;
  currentUserId: string;
  memberNames: Record<string, string>;
  goTab: (t: ApplicationOverviewTab) => void;
  onAddTask: () => void;
  onCompleteTask: (key: string) => void;
  /** EDGEX-216 item 4: the Stage tile's "Move to <next> →" link (null = hidden: no next stage or no edit rights). */
  nextStageName?: string | null;
  onMoveNext?: () => void;
  /** The note saved on the application (pinned "Earlier note"), and the feed notes (null while loading). */
  earlierNote?: string | null;
  notes?: ApplicationNote[] | null;
  onAddNote?: () => void;
  /** Opens the Edit dialog ("+ Add agent", the Earlier note's Edit). Absent = can't edit. */
  onEditApplication?: () => void;
  agentName?: string | null;
}

/**
 * Overview for an application: the lead page's Highlights cards and Activity / Tasks sections (same components),
 * fed with APPLICATION data. Not shown here: the lead's Orca brief and "Ready to apply" (both are about the student's
 * lead file, not an application).
 */
export function ApplicationOverview(p: ApplicationOverviewProps) {
  const { application: app, stage } = p;
  const router = useRouter();
  const nameOf = (id: string | null) => (!id ? null : id === p.currentUserId ? "You" : p.memberNames[id] ?? null);

  const open = (p.tasks ?? []).filter((t) => !t.done);
  const next = pickNextTask(open);
  const nextDue = dueLabel(next?.due_date, new Date(), "md");
  const deadline = dueLabel(app.application_deadline, new Date(), "md");

  const lastStageMove = (p.feed ?? []).find((f) => f.kind === "stage");
  const latest = p.feed?.[0] ?? null;
  const assignee = nameOf(p.assigneeId);
  const inStage = daysInStage(lastStageMove?.at ?? app.created_at);
  const latestNotes = (p.notes ?? []).slice(0, 2);

  return (
    <div className="px-4 pb-4 pt-1">
      <Section title="Highlights" />
      {/* EDGEX-234: 6 tiles always fill their rows: 2 x 3, 3 x 2 or 6 x 1, by the column's own width (never 4 or 5 across). */}
      <div className="@container">
      <div className="grid grid-cols-2 gap-2 @[520px]:grid-cols-3 @[1000px]:grid-cols-6">
        <HighlightCard
          // EDGEX-216 item 5: "Move to <next> →" gets its own line under "<n> days in stage" (it was cut off as "Mo…"),
          // so this tile grows a little instead of truncating; the shared card keeps its fixed height everywhere else.
          className={cn("max-[430px]:order-3 max-[430px]:col-span-2", p.nextStageName && "h-auto min-h-[86px] max-[430px]:h-auto max-[430px]:min-h-[74px]")}
          label="Stage · status" icon={<CircleDashedIcon />} valueTitle={stage?.name ?? "No stage"}
          value={<>{stage && <Dot color={stage.color} />}<ValueText>{stage?.name ?? "No stage"}</ValueText></>}
          sub={p.nextStageName ? (
            <span className="flex flex-col items-start">
              <span>{inStage}</span>
              <button
                type="button" onClick={p.onMoveNext} data-testid="stage-tile-move-next" title={`Move to ${p.nextStageName}`}
                className="max-w-full whitespace-normal break-words rounded-[4px] text-left text-[#266df0] outline-none hover:underline focus-visible:ring-2 focus-visible:ring-[#266df0]/50"
              >
                Move to {p.nextStageName} →
              </button>
            </span>
          ) : inStage}
          subTitle={p.nextStageName ? `${inStage} · Move to ${p.nextStageName}` : undefined}
        />

        {p.tasks ? (
          next ? (
            <HighlightCard
              className="max-[430px]:order-1" label="Next step" icon={<ArrowRightIcon />} editable onClick={() => p.goTab("tasks")}
              tone={nextDue?.overdue ? "warn" : "ink"} subTone={nextDue?.overdue ? "warn" : "muted"}
              valueTitle={next.title} value={<ValueText>{next.title}</ValueText>} sub={[nextDue?.text, next.assignee_name].filter(Boolean).join(" · ")}
            />
          ) : deadline ? (
            <HighlightCard
              className="max-[430px]:order-1" label="Next step" icon={<ArrowRightIcon />} editable onClick={p.onAddTask}
              tone={deadline.overdue ? "warn" : "ink"} subTone={deadline.overdue ? "warn" : "muted"}
              value={<ValueText>Application deadline</ValueText>} sub={deadline.text}
            />
          ) : (
            <HighlightCard className="max-[430px]:order-1" label="Next step" icon={<ArrowRightIcon />} editable onClick={p.onAddTask} tone="warn" value={<ValueText>None booked</ValueText>} sub="+ Add task" subTone="add" />
          )
        ) : (
          <HighlightCard className="max-[430px]:order-1" label="Next step" icon={<ArrowRightIcon />} loadingValue={140} loadingSub={90} />
        )}

        <HighlightCard
          className="max-[430px]:order-2" label="Last touch" icon={<ClockIcon />}
          cardTitle={`Created ${formatDate(app.created_at)} · Updated ${formatDate(app.updated_at)}`}
          value={<ValueText>{latest ? relativeDays(latest.at) : relativeDays(app.created_at)}</ValueText>}
          sub={latest ? [latest.actor_id ? nameOf(latest.actor_id) ?? latest.actor_name : latest.source, latest.verb].filter(Boolean).join(" · ") : "Created"}
        />

        <HighlightCard
          className="max-[430px]:order-4 max-[430px]:col-span-2" label="Assignee" icon={<UserIcon />} tone={assignee ? "ink" : "empty"} valueTitle={assignee ?? "Unassigned"}
          value={assignee ? <><Avatar initials={initialsOf(p.assigneeId ? p.memberNames[p.assigneeId] ?? assignee : assignee)} /><ValueText>{assignee}</ValueText></> : <ValueText>Unassigned</ValueText>}
          sub=""
        />

        {/* "Agent" replaces "Plan" (the header already shows university, program, intake and country). */}
        <HighlightCard
          className="max-[430px]:order-5 max-[430px]:col-span-2" label="Agent" icon={<HandshakeIcon />}
          tone={app.agent_id ? "ink" : "empty"} valueTitle={p.agentName ?? undefined}
          value={<ValueText>{app.agent_id ? p.agentName ?? "Unknown agent" : "No agent"}</ValueText>}
          sub={!app.agent_id && p.onEditApplication ? (
            <button type="button" onClick={p.onEditApplication} data-testid="add-agent" className="rounded-[4px] outline-none hover:underline focus-visible:ring-2 focus-visible:ring-[#266df0]/50">
              + Add agent
            </button>
          ) : ""}
          subTone="add"
        />

        <HighlightCard
          className="max-[430px]:order-6 max-[430px]:col-span-2" label="Documents" icon={<FileTextIcon />} editable onClick={() => p.goTab("documents")}
          tone={p.documentCount ? "ink" : "empty"} loadingValue={p.documentCount === null ? 70 : undefined}
          value={p.documentCount === null ? undefined : <ValueText>{p.documentCount === 0 ? "None yet" : `${p.documentCount} ${p.documentCount === 1 ? "file" : "files"}`}</ValueText>}
          sub={app.offer_type ? `${app.offer_type === "unconditional" ? "Unconditional" : "Conditional"} offer` : "on this application"}
        />
      </div>
      </div>

      {/* Notes (EDGEX-216 B4): the Earlier note + the latest 2 notes; everything else is in the Notes tab. */}
      <Section title="Notes" right={<ViewAll onClick={() => p.goTab("notes")} />} />
      <div className="space-y-2" data-testid="overview-notes">
        {p.earlierNote && <EarlierNote text={p.earlierNote} onEdit={p.onEditApplication} />}
        {p.notes === null || p.notes === undefined ? (
          <SkeletonRows widths={["55%", "40%"]} />
        ) : latestNotes.length > 0 ? (
          latestNotes.map((n) => (
            <div key={n.id} className="rounded-[12px] p-3 shadow-[inset_0_0_0_1px_#eeeff1]">
              <p className="m-0 line-clamp-3 whitespace-pre-wrap break-words text-[14px] leading-5 text-[#101112]">{n.content}</p>
              <p className="m-0 mt-1.5 text-[12px] text-black/50">{nameOf(n.user_id) ?? n.user_email} · {formatTime(n.created_at)}</p>
            </div>
          ))
        ) : !p.earlierNote ? (
          <div className="flex h-8 items-center rounded-[8px] px-2 text-[14px] font-medium text-black/50 shadow-[inset_0_0_0_1px_#eeeff1]" data-testid="overview-notes-empty">
            No notes yet
            {p.onAddNote && (
              <button type="button" onClick={p.onAddNote} className="ml-auto rounded-[4px] text-[13px] text-[#266df0] outline-none hover:underline focus-visible:ring-2 focus-visible:ring-[#266df0]/50">
                + Add note
              </button>
            )}
          </div>
        ) : null}
      </div>

      <Section title="Activity" right={<ViewAll onClick={() => p.goTab("activity")} />} />
      {p.feed ? (p.feed.length > 0 ? <Timeline rows={p.feed.slice(0, 5)} currentUserId={p.currentUserId} dateFormat="md" /> : <EmptyRow text="No activity yet" />) : <TimelineSkeleton widths={["60%", "45%", "52%"]} />}

      {p.tasks && (
        <TasksSection
          count={open.length}
          items={open.map((t) => ({ id: t.key, title: t.title, due_date: t.due_date }))}
          onAdd={p.onAddTask} dateFormat="md" onComplete={p.onCompleteTask} onOpen={(key) => { const t = open.find((x) => x.key === key); if (t?.source === "task") router.push(`/tasks/${t.id}`); else p.goTab("tasks"); }}
        />
      )}
    </div>
  );
}
