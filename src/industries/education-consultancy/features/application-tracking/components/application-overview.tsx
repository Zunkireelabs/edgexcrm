"use client";

import { useRouter } from "next/navigation";
import { ArrowRightIcon, CircleDashedIcon, ClockIcon, FileTextIcon, GraduationCapIcon, UserIcon } from "@/components/icons";
import type { Application, ApplicationStage } from "@/types/database";
import { normalizeDestinations } from "@/lib/leads/destination-normalize";
import { Avatar, Dot, HighlightCard, Section, ValueText, ViewAll, initialsOf } from "../../record-preview/parts";
import { EmptyRow } from "../../lead-detail/right-rail";
import { Timeline, TimelineSkeleton } from "../../record-preview/timeline";
import { TasksSection } from "../../record-preview/tasks-section";
import { daysInStage, dueLabel, pickNextTask, relativeDays } from "../../record-preview/lib/labels";
import type { FeedItem } from "../../lead-detail/lib/activity-merge";
import type { UnifiedTask } from "../../lead-detail/lib/tasks-merge";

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
  const destinations = normalizeDestinations(app.countries ?? []).join(", ");
  const planSub = [app.intake_term, destinations].filter(Boolean).join(" · ");

  return (
    <div className="px-4 pb-4 pt-1">
      <Section title="Highlights" />
      <div className="grid grid-cols-3 gap-2 max-[560px]:grid-cols-2">
        <HighlightCard
          className="max-[430px]:order-3 max-[430px]:col-span-2" label="Stage · status" icon={<CircleDashedIcon />} valueTitle={stage?.name ?? "No stage"}
          value={<>{stage && <Dot color={stage.color} />}<ValueText>{stage?.name ?? "No stage"}</ValueText></>}
          sub={daysInStage(lastStageMove?.at ?? app.created_at)}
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
          value={<ValueText>{latest ? relativeDays(latest.at) : relativeDays(app.created_at)}</ValueText>}
          sub={latest ? [latest.actor_id ? nameOf(latest.actor_id) ?? latest.actor_name : latest.source, latest.verb].filter(Boolean).join(" · ") : "Created"}
        />

        <HighlightCard
          className="max-[430px]:order-4 max-[430px]:col-span-2" label="Assignee" icon={<UserIcon />} tone={assignee ? "ink" : "empty"} valueTitle={assignee ?? "Unassigned"}
          value={assignee ? <><Avatar initials={initialsOf(p.assigneeId ? p.memberNames[p.assigneeId] ?? assignee : assignee)} /><ValueText>{assignee}</ValueText></> : <ValueText>Unassigned</ValueText>}
          sub=""
        />

        <HighlightCard
          className="max-[430px]:order-5 max-[430px]:col-span-2" label="Plan" icon={<GraduationCapIcon />} valueTitle={`${app.university_name} · ${app.program_name}`}
          value={<ValueText>{app.university_name}</ValueText>} sub={[app.program_name, planSub].filter(Boolean).join(" · ")}
        />

        <HighlightCard
          className="max-[430px]:order-6 max-[430px]:col-span-2" label="Documents" icon={<FileTextIcon />} editable onClick={() => p.goTab("documents")}
          tone={p.documentCount ? "ink" : "empty"} loadingValue={p.documentCount === null ? 70 : undefined}
          value={p.documentCount === null ? undefined : <ValueText>{p.documentCount === 0 ? "None yet" : `${p.documentCount} ${p.documentCount === 1 ? "file" : "files"}`}</ValueText>}
          sub={app.offer_type ? `${app.offer_type === "unconditional" ? "Unconditional" : "Conditional"} offer` : "on this application"}
        />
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
