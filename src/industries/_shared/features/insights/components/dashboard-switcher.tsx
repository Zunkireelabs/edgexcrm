"use client";

import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  SquaresFourIcon,
  PlusIcon,
  CaretDownIcon,
  CheckIcon,
  GearIcon,
  TrashIcon,
  DotsThreeVerticalIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { DashboardBuilderDialog } from "./dashboard-builder-dialog";
import type { Dashboard } from "@/types/database";
import { useConfirm } from "@/components/ui/confirm-dialog";

interface DashboardSwitcherProps {
  dashboards: Dashboard[];
  currentDashboard: Dashboard;
  canManage: boolean;
  industryId: string | null;
}

export function DashboardSwitcher({
  dashboards,
  currentDashboard,
  canManage,
  industryId,
}: DashboardSwitcherProps) {
  const { confirm, confirmDialog } = useConfirm();
  const router = useRouter();
  const [isOpen, setIsOpen] = useState(false);
  const [builderOpen, setBuilderOpen] = useState(false);
  const [editMode, setEditMode] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [actionsOpen, setActionsOpen] = useState(false);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);

  // dashboards arrive sorted by sort_order ASC, created_at ASC — first entry is the default
  const defaultId = dashboards[0]?.id;

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
      if (actionsRef.current && !actionsRef.current.contains(event.target as Node)) {
        setActionsOpen(false);
      }
    }
    if (isOpen || actionsOpen) {
      document.addEventListener("mousedown", handleClickOutside);
      return () => document.removeEventListener("mousedown", handleClickOutside);
    }
  }, [isOpen, actionsOpen]);

  useEffect(() => {
    if (!isOpen) return;
    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") setIsOpen(false);
    }
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isOpen]);

  function handleSelect(id: string) {
    setIsOpen(false);
    if (id !== currentDashboard.id) router.push(`/insights/dashboards/${id}`);
  }

  function openCreate() {
    setIsOpen(false);
    setEditMode(false);
    setBuilderOpen(true);
  }

  function openEdit() {
    setEditMode(true);
    setBuilderOpen(true);
  }

  function handleBuilderClose() {
    setBuilderOpen(false);
    setEditMode(false);
  }

  function handleCreated(id: string) {
    handleBuilderClose();
    router.push(`/insights/dashboards/${id}`);
  }

  async function handleDelete() {
    if (!(await confirm({ title: `Delete "${currentDashboard.name}"?`, description: "This cannot be undone.", confirmLabel: "Delete" }))) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/v1/dashboards/${currentDashboard.id}`, { method: "DELETE" });
      if (res.ok) router.push("/insights/dashboards");
    } finally {
      setDeleting(false);
    }
  }

  return (
    <>
      <div className="flex items-center gap-2">
        <div ref={dropdownRef} className="relative">
          <button
            type="button"
            onClick={() => setIsOpen(!isOpen)}
            className="inline-flex items-center gap-1.5 h-7 px-2.5 text-xs font-medium rounded-md border border-gray-300 bg-white text-gray-600 hover:bg-[#0000170b] transition-colors"
          >
            <SquaresFourIcon className="h-3 w-3 shrink-0" />
            <span className="truncate max-w-[160px]">{currentDashboard.name}</span>
            <CaretDownIcon className={`h-3 w-3 shrink-0 transition-transform ${isOpen ? "rotate-180" : ""}`} />
          </button>

          {isOpen && (
            <div className="absolute top-full left-0 mt-1.5 w-72 bg-white rounded-lg shadow-lg border border-gray-200 z-50 animate-in fade-in slide-in-from-top-2 duration-200">
              <div className="max-h-56 overflow-y-auto py-1">
                {dashboards.map((d) => {
                  const isSelected = d.id === currentDashboard.id;
                  const isDefault = d.id === defaultId;
                  return (
                    <button
                      key={d.id}
                      type="button"
                      onClick={() => handleSelect(d.id)}
                      className="w-full flex items-start gap-2.5 px-3 py-2 text-left transition-colors hover:bg-[#0000170b]"
                    >
                      <div
                        className={`mt-0.5 w-3.5 h-3.5 rounded-full border-2 flex items-center justify-center shrink-0 ${
                          isSelected ? "border-[#0f0f10] bg-[#0f0f10]" : "border-gray-300"
                        }`}
                      >
                        {isSelected && <CheckIcon className="w-2 h-2 text-white" />}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5">
                          {isDefault && (
                            <span className="text-[10px] px-1.5 py-0.5 rounded bg-gray-100 text-gray-700 font-medium shrink-0">
                              Default
                            </span>
                          )}
                          <span className="text-xs font-medium truncate text-[#0f0f10]">
                            {d.name}
                          </span>
                        </div>
                        <div className="text-[11px] text-[#787871] mt-0.5">
                          {d.widgets.length} {d.widgets.length === 1 ? "widget" : "widgets"}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {canManage && (
                <>
                  <div className="h-px bg-gray-100" />
                  <div className="p-1">
                    <button
                      type="button"
                      onClick={openCreate}
                      className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-gray-700 rounded-md hover:bg-gray-50 transition-colors"
                    >
                      <PlusIcon className="h-3.5 w-3.5" />
                      Create New Dashboard
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </div>

        {canManage && (
          <div ref={actionsRef} className="relative">
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={() => setActionsOpen(!actionsOpen)}
              title="More options"
              aria-expanded={actionsOpen}
              aria-haspopup="true"
            >
              <DotsThreeVerticalIcon className="h-4 w-4" />
            </Button>

            {actionsOpen && (
              <div className="absolute right-0 top-full mt-1 w-40 bg-white rounded-lg shadow-lg border border-gray-200 z-50 animate-in fade-in slide-in-from-top-2 duration-200">
                <div className="py-1">
                  <button
                    type="button"
                    onClick={() => { openEdit(); setActionsOpen(false); }}
                    className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-gray-700 hover:bg-gray-50 transition-colors"
                  >
                    <GearIcon className="h-3.5 w-3.5" />
                    Settings
                  </button>
                  <button
                    type="button"
                    onClick={() => { handleDelete(); setActionsOpen(false); }}
                    disabled={deleting}
                    className="w-full flex items-center gap-2 px-3 py-2 text-xs font-medium text-red-600 hover:bg-red-50 transition-colors"
                  >
                    <TrashIcon className="h-3.5 w-3.5" />
                    Delete
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <DashboardBuilderDialog
        open={builderOpen}
        onClose={handleBuilderClose}
        editing={editMode ? currentDashboard : null}
        onCreated={handleCreated}
        industryId={industryId}
      />
      {confirmDialog}
    </>
  );
}
