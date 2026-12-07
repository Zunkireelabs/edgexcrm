"use client";

import { useState, useEffect } from "react";
import {
  DndContext,
  DragEndEvent,
  PointerSensor,
  useSensor,
  useSensors,
  closestCenter,
} from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
  useSortable,
  arrayMove,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DotsSixVerticalIcon,
  PencilSimpleIcon,
  TrashIcon,
  PlusIcon,
  WarningIcon,
} from "@/components/icons";
import { toast } from "sonner";
import type { PipelineWithCounts, PipelineStageWithCount } from "@/types/database";
import { StageEditor } from "./StageEditor";

interface PipelineSettingsModalProps {
  open: boolean;
  onClose: () => void;
  pipeline: PipelineWithCounts;
  /** When true, hides pipeline-level controls; only shows stage add/edit/reorder/delete. */
  listStageMode?: boolean;
  /** it_agency only: relabels "Stage(s)" as "Status(es)" in list-stage mode. */
  statusMode?: boolean;
}

interface SortableStageItemProps {
  stage: PipelineStageWithCount;
  onEdit: (stage: PipelineStageWithCount) => void;
  onDelete: (stage: PipelineStageWithCount) => void;
  stageWordLower: string;
}

function SortableStageItem({ stage, onEdit, onDelete, stageWordLower }: SortableStageItemProps) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: stage.id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className="flex items-center gap-2 p-2 bg-background border rounded-lg group"
    >
      {/* Drag Handle */}
      <button
        type="button"
        className="cursor-grab active:cursor-grabbing p-1 text-muted-foreground hover:text-foreground"
        {...attributes}
        {...listeners}
      >
        <DotsSixVerticalIcon className="h-4 w-4" />
      </button>

      {/* Color Dot */}
      <div
        className="w-3 h-3 rounded-full shrink-0"
        style={{ backgroundColor: stage.color }}
      />

      {/* Stage Name */}
      <span className="flex-1 text-sm font-medium">{stage.name}</span>

      {/* Badges */}
      <div className="flex items-center gap-1.5">
        {stage.is_default && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-100 text-blue-700 font-medium">
            Default
          </span>
        )}
        {stage.is_terminal && stage.terminal_type === "won" && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-green-100 text-green-700 font-medium">
            Won
          </span>
        )}
        {stage.is_terminal && stage.terminal_type === "lost" && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-red-100 text-red-700 font-medium">
            Lost
          </span>
        )}
        {stage.lead_count > 0 && (
          <span className="text-[10px] px-1.5 py-0.5 rounded bg-muted text-muted-foreground">
            {stage.lead_count} leads
          </span>
        )}
      </div>

      {/* Actions */}
      <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={() => onEdit(stage)}
        >
          <PencilSimpleIcon className="h-3 w-3" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          onClick={() => onDelete(stage)}
          disabled={stage.lead_count > 0}
          title={stage.lead_count > 0 ? `Cannot delete ${stageWordLower} with leads` : `Delete ${stageWordLower}`}
        >
          <TrashIcon className="h-3 w-3" />
        </Button>
      </div>
    </div>
  );
}

export function PipelineSettingsModal({
  open,
  onClose,
  pipeline,
  listStageMode = false,
  statusMode = false,
}: PipelineSettingsModalProps) {
  const stageWord = statusMode ? "Status" : "Stage";
  const stageWordLower = statusMode ? "status" : "stage";
  const [name, setName] = useState(pipeline.name);
  const [isDefault, setIsDefault] = useState(pipeline.is_default);
  const [stages, setStages] = useState<PipelineStageWithCount[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [editingStage, setEditingStage] = useState<PipelineStageWithCount | null>(null);
  const [isAddingStage, setIsAddingStage] = useState(false);
  const [deleteConfirm, setDeleteConfirm] = useState<PipelineStageWithCount | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: { distance: 5 },
    })
  );

  const fetchPipelineDetails = async () => {
    setIsLoading(true);
    try {
      const res = await fetch(`/api/v1/pipelines/${pipeline.id}`);
      const json = await res.json();
      if (json.data) {
        setName(json.data.name);
        setIsDefault(json.data.is_default);
        setStages(json.data.stages || []);
      }
    } catch {
      toast.error("Couldn't load pipeline details. Try again.");
    } finally {
      setIsLoading(false);
    }
  };

  // Fetch pipeline details with stages
  useEffect(() => {
    if (open) {
      fetchPipelineDetails();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, pipeline.id]);

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const oldIndex = stages.findIndex((s) => s.id === active.id);
    const newIndex = stages.findIndex((s) => s.id === over.id);

    const newStages = arrayMove(stages, oldIndex, newIndex);
    setStages(newStages);

    // Save new order to server
    try {
      const res = await fetch(`/api/v1/pipelines/${pipeline.id}/stages/reorder`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stage_ids: newStages.map((s) => s.id) }),
      });

      if (!res.ok) {
        throw new Error("Couldn't reorder. Try again.");
      }
    } catch {
      toast.error("Couldn't save stage order. Try again.");
      // Revert on error
      fetchPipelineDetails();
    }
  };

  const handleSave = async () => {
    if (!name.trim()) {
      toast.error("Pipeline name is required");
      return;
    }

    setIsSaving(true);
    try {
      const res = await fetch(`/api/v1/pipelines/${pipeline.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          is_default: isDefault,
        }),
      });

      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error?.message || "Couldn't save. Try again.");
      }

      toast.success("Pipeline updated");
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't save pipeline. Try again.");
    } finally {
      setIsSaving(false);
    }
  };

  const handleDeletePipeline = async () => {
    if (pipeline.is_default) {
      toast.error("Cannot delete the default pipeline");
      return;
    }

    if (pipeline.lead_count > 0) {
      toast.error(`Cannot delete pipeline with ${pipeline.lead_count} leads`);
      return;
    }

    try {
      const res = await fetch(`/api/v1/pipelines/${pipeline.id}`, {
        method: "DELETE",
      });

      if (!res.ok) {
        const json = await res.json();
        throw new Error(json.error?.message || "Couldn't delete. Try again.");
      }

      toast.success("Pipeline deleted");
      onClose();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't delete pipeline. Try again.");
    }
  };

  const handleStageEditSave = async (stageData: {
    name: string;
    color: string;
    is_terminal: boolean;
    terminal_type: string | null;
    is_default: boolean;
  }) => {
    if (!editingStage) return;

    try {
      const res = await fetch(
        `/api/v1/pipelines/${pipeline.id}/stages/${editingStage.id}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(stageData),
        }
      );

      if (!res.ok) {
        const json = await res.json();
        throw new Error(json.error?.message || "Couldn't update stage. Try again.");
      }

      toast.success(`${stageWord} updated`);
      setEditingStage(null);
      fetchPipelineDetails();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't update stage. Try again.");
    }
  };

  const handleAddStage = async (stageData: {
    name: string;
    color: string;
    is_terminal: boolean;
    terminal_type: string | null;
    is_default: boolean;
  }) => {
    try {
      const res = await fetch(`/api/v1/pipelines/${pipeline.id}/stages`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(stageData),
      });

      if (!res.ok) {
        const json = await res.json();
        throw new Error(json.error?.message || "Couldn't add stage. Try again.");
      }

      toast.success(`${stageWord} added`);
      setIsAddingStage(false);
      fetchPipelineDetails();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't add stage. Try again.");
    }
  };

  const handleDeleteStage = async (stage: PipelineStageWithCount) => {
    try {
      const res = await fetch(
        `/api/v1/pipelines/${pipeline.id}/stages/${stage.id}`,
        { method: "DELETE" }
      );

      if (!res.ok) {
        const json = await res.json();
        throw new Error(json.error?.message || "Couldn't delete stage. Try again.");
      }

      toast.success(`${stageWord} deleted`);
      setDeleteConfirm(null);
      fetchPipelineDetails();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Couldn't delete stage. Try again.");
    }
  };

  const wonStages = stages.filter((s) => s.terminal_type === "won");
  const lostStages = stages.filter((s) => s.terminal_type === "lost");
  const hasRequiredTerminals = wonStages.length >= 1 && lostStages.length >= 1;

  return (
    <>
      <Dialog open={open} onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="sm:max-w-[500px] max-h-[85vh] overflow-hidden flex flex-col">
          <DialogHeader>
            <DialogTitle>{listStageMode ? `Manage ${stageWord}s` : "Pipeline Settings"}</DialogTitle>
          </DialogHeader>

          <div className="flex-1 overflow-y-auto space-y-6 py-4">
            {isLoading ? (
              <div className="flex items-center justify-center py-8">
                <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary" />
              </div>
            ) : (
              <>
                {/* Pipeline Name — hidden in list-stage mode */}
                {!listStageMode && (
                  <div className="space-y-2">
                    <Label htmlFor="pipeline-settings-name">Pipeline Name</Label>
                    <Input
                      id="pipeline-settings-name"
                      value={name}
                      onChange={(e) => setName(e.target.value)}
                    />
                  </div>
                )}

                {/* Default Pipeline Checkbox — hidden in list-stage mode */}
                {!listStageMode && (
                  <div className="flex items-center gap-2">
                    <Checkbox
                      id="is-default"
                      checked={isDefault}
                      onCheckedChange={(checked) => setIsDefault(!!checked)}
                    />
                    <Label htmlFor="is-default" className="font-normal cursor-pointer">
                      Set as default pipeline
                    </Label>
                  </div>
                )}

                {/* Stages Section */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <Label>{stageWord}s</Label>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setIsAddingStage(true)}
                    >
                      <PlusIcon className="h-4 w-4 mr-1" />
                      Add {stageWord}
                    </Button>
                  </div>

                  {/* Validation Warning — hidden in list-stage mode (won/lost not required) */}
                  {!listStageMode && !hasRequiredTerminals && (
                    <div className="flex items-start gap-2 p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-800 text-sm">
                      <WarningIcon className="h-4 w-4 shrink-0 mt-0.5" />
                      <span>
                        Pipeline must have at least one &quot;Won&quot; and one &quot;Lost&quot; stage.
                      </span>
                    </div>
                  )}

                  {/* Sortable Stage List */}
                  <DndContext
                    sensors={sensors}
                    collisionDetection={closestCenter}
                    onDragEnd={handleDragEnd}
                  >
                    <SortableContext
                      items={stages.map((s) => s.id)}
                      strategy={verticalListSortingStrategy}
                    >
                      <div className="space-y-2">
                        {stages.map((stage) => (
                          <SortableStageItem
                            key={stage.id}
                            stage={stage}
                            onEdit={setEditingStage}
                            onDelete={setDeleteConfirm}
                            stageWordLower={stageWordLower}
                          />
                        ))}
                      </div>
                    </SortableContext>
                  </DndContext>

                  {stages.length === 0 && (
                    <div className="text-center py-8 text-muted-foreground text-sm">
                      No stages yet. Add your first stage.
                    </div>
                  )}
                </div>
              </>
            )}
          </div>

          <DialogFooter className="flex-col sm:flex-row gap-2 border-t pt-4">
            {!listStageMode && (
              <Button
                type="button"
                variant="destructive"
                onClick={handleDeletePipeline}
                disabled={pipeline.is_default || pipeline.lead_count > 0}
                className="sm:mr-auto"
              >
                Delete pipeline
              </Button>
            )}
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="button" onClick={handleSave} disabled={isSaving}>
              {isSaving ? "Saving..." : "Save Changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Stage Editor for Editing */}
      {editingStage && (
        <StageEditor
          open={!!editingStage}
          onClose={() => setEditingStage(null)}
          onSave={handleStageEditSave}
          stage={editingStage}
          mode="edit"
          statusMode={statusMode}
        />
      )}

      {/* Stage Editor for Adding */}
      {isAddingStage && (
        <StageEditor
          open={isAddingStage}
          onClose={() => setIsAddingStage(false)}
          onSave={handleAddStage}
          mode="add"
          statusMode={statusMode}
        />
      )}

      {/* Delete Confirmation Dialog */}
      {deleteConfirm && (
        <Dialog open={!!deleteConfirm} onOpenChange={() => setDeleteConfirm(null)}>
          <DialogContent className="sm:max-w-[400px]">
            <DialogHeader>
              <DialogTitle>Delete {stageWord}</DialogTitle>
            </DialogHeader>
            <p className="text-sm text-muted-foreground py-4">
              Are you sure you want to delete the {stageWordLower} &quot;{deleteConfirm.name}&quot;?
              This action cannot be undone.
            </p>
            <DialogFooter>
              <Button variant="outline" onClick={() => setDeleteConfirm(null)}>
                Cancel
              </Button>
              <Button
                variant="destructive"
                onClick={() => handleDeleteStage(deleteConfirm)}
              >
                Delete
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
