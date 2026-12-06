"use client";

import { SECTION_TITLE_CLASS } from "@/components/dashboard/lead/section-title";
import { useCallback } from "react";
import Link from "next/link";
import { PlusIcon, CircleNotchIcon, DotsSixVerticalIcon } from "@/components/icons";
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  useSortable,
  arrayMove,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "./status-badge";
import { useLeadApplications, type ApplicationsApi } from "../hooks/use-lead-applications";
import type { Application, ApplicationStage } from "@/types/database";
import { normalizeDestinations } from "@/lib/leads/destination-normalize";

interface ApplicationsCardProps {
  leadId: string;
  canManage: boolean;
  disabled?: boolean;
  /** EDGEX-183: the viewer's role is exactly "owner" — skips the profile pre-check pop-up. Default false. */
  isOwner?: boolean;
  /** Lead page: the shared applications state (also read by the right rail). Omit and the card owns its own. */
  store?: ApplicationsApi;
}

/** Inner card body — shared by the static and sortable variants. */
function ApplicationBody({
  app,
  stages,
  leadId,
}: {
  app: Application;
  stages: ApplicationStage[];
  leadId: string;
}) {
  const stage =
    (app.application_stages as ApplicationStage | null) ??
    stages.find((s) => s.id === app.stage_id) ??
    null;
  const countriesLabel = app.countries && app.countries.length > 0 ? normalizeDestinations(app.countries).join(", ") : null;
  const intakeCountry = [app.intake_term, countriesLabel].filter(Boolean).join(" · ");
  return (
    <Link
      href={`/applications/${app.id}?from=lead&leadId=${leadId}`}
      prefetch={false}
      className="block flex-1 min-w-0"
    >
      <p className="text-sm font-medium">{app.university_name}</p>
      {app.program_name && (
        <p className="text-sm text-muted-foreground mt-0.5">{app.program_name}</p>
      )}
      {intakeCountry && (
        <p className="text-xs text-muted-foreground mt-0.5">{intakeCountry}</p>
      )}
      {(stage || app.application_deadline) && (
        <div className="flex items-center gap-2 mt-1.5">
          {stage && (
            <StatusBadge
              slug={stage.slug}
              name={stage.name}
              color={stage.color}
              terminalType={stage.terminal_type}
            />
          )}
          {app.application_deadline && (
            <span className="text-xs text-muted-foreground">
              {new Date(app.application_deadline).toLocaleDateString(undefined, {
                month: "short",
                day: "numeric",
                year: "numeric",
              })}
            </span>
          )}
        </div>
      )}
    </Link>
  );
}

/** Draggable row — drag via the grip handle so the card body stays clickable. */
function SortableApplicationRow({
  app,
  stages,
  leadId,
}: {
  app: Application;
  stages: ApplicationStage[];
  leadId: string;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: app.id });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    zIndex: isDragging ? 10 : undefined,
  };
  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`flex items-start gap-1.5 border rounded-md p-3 transition-colors ${
        isDragging ? "shadow-lg ring-2 ring-primary/20 border-primary/30 bg-background" : "hover:bg-muted/30"
      }`}
    >
      <button
        type="button"
        className="cursor-grab active:cursor-grabbing p-0.5 -ml-1 text-muted-foreground/40 hover:text-muted-foreground shrink-0 mt-0.5"
        onClick={(e) => e.preventDefault()}
        aria-label="Reorder application"
        {...attributes}
        {...listeners}
      >
        <DotsSixVerticalIcon className="h-4 w-4" />
      </button>
      <ApplicationBody app={app} stages={stages} leadId={leadId} />
    </div>
  );
}

export function ApplicationsCard({ leadId, canManage, disabled = false, isOwner = false, store }: ApplicationsCardProps) {
  const own = useLeadApplications(leadId, { enabled: !store, locked: disabled, isOwner });
  const { applications, setApplications, stages, loading, checkingProfile, requestAdd: handleAddClick } = store ?? own;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } })
  );

  const handleDragEnd = useCallback(
    async (event: DragEndEvent) => {
      const { active, over } = event;
      if (!over || active.id === over.id) return;

      const prev = applications;
      const oldIndex = prev.findIndex((a) => a.id === active.id);
      const newIndex = prev.findIndex((a) => a.id === over.id);
      if (oldIndex < 0 || newIndex < 0) return;

      const reordered = arrayMove(prev, oldIndex, newIndex);
      setApplications(reordered); // optimistic

      try {
        const res = await fetch(`/api/v1/leads/${leadId}/applications/reorder`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ orderedIds: reordered.map((a) => a.id) }),
        });
        if (!res.ok) throw new Error("Couldn't reorder. Try again.");
      } catch {
        setApplications(prev); // revert
        toast.error("Couldn't reorder applications. Please try again.");
      }
    },
    [applications, leadId, setApplications]
  );

  return (
    <>
      <Card className="shadow-none rounded-lg py-0">
        <CardHeader className="pt-4 pb-3">
          <div className="flex items-center justify-between">
            <span className={`${SECTION_TITLE_CLASS} flex items-center gap-2`}>
              Applications
              {!loading && (
                <Badge variant="secondary" className="h-5 rounded-full px-1.5 text-xs normal-case">
                  {applications.length}
                </Badge>
              )}
            </span>
            {canManage && (
              // While consent is unsigned the "+" is only dimmed (aria-disabled), not disabled: clicking it
              // opens the "complete the consent form first" pop-up instead of doing nothing.
              <span title={disabled ? "Unlocks after consent" : "Add Application"}>
                <Button
                  size="sm"
                  variant="ghost"
                  className={`h-6 w-6 p-0${disabled ? " opacity-50" : ""}`}
                  onClick={handleAddClick}
                  aria-label={disabled ? "Add Application (sign consent first)" : "Add Application"}
                  aria-disabled={disabled || undefined}
                  disabled={checkingProfile}
                >
                  <PlusIcon className="h-3.5 w-3.5" />
                </Button>
              </span>
            )}
          </div>
        </CardHeader>

        <CardContent className="pb-4">
          {loading ? (
            <div className="flex justify-center py-3">
              <CircleNotchIcon className="h-4 w-4 animate-spin text-muted-foreground" />
            </div>
          ) : applications.length === 0 ? (
            <p className="text-xs text-muted-foreground text-center py-2">No applications yet.</p>
          ) : canManage ? (
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
              <SortableContext
                items={applications.map((a) => a.id)}
                strategy={verticalListSortingStrategy}
              >
                <div className="space-y-2">
                  {applications.map((app) => (
                    <SortableApplicationRow key={app.id} app={app} stages={stages} leadId={leadId} />
                  ))}
                </div>
              </SortableContext>
            </DndContext>
          ) : (
            <div className="space-y-2">
              {applications.map((app) => (
                <div key={app.id} className="flex border rounded-md p-3 hover:bg-muted/30 transition-colors">
                  <ApplicationBody app={app} stages={stages} leadId={leadId} />
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {!store && own.dialogs}
    </>
  );
}
