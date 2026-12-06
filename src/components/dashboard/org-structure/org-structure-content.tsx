"use client";

import { useState, useEffect, useCallback } from "react";
import { NetworkIcon, ListIcon, GitBranchIcon, UsersIcon, PlusIcon } from "@/components/icons";
import { cn } from "@/lib/utils";
import { OrgStructureEditor } from "./org-structure-editor";
import { OrgStructureHierarchy } from "./org-structure-hierarchy";
import { TeamManagement } from "@/components/dashboard/team-management";
import type { OrgLayerWithPositions, OrgMember } from "./types";
import { PageTitle } from "@/components/ui/page-title";
import { ViewSwitch } from "@/components/ui/view-switch";
type ViewMode = "editor" | "hierarchy" | "manage";

interface OrgStructureContentProps {
  role: string;
  tenantId: string;
  userId: string;
  industryId?: string;
  maxBranches?: number;
}

export function OrgStructureContent({ role, tenantId, userId, industryId, maxBranches = 1 }: OrgStructureContentProps) {
  const [viewMode, setViewMode] = useState<ViewMode>("editor");
  const [prevViewMode, setPrevViewMode] = useState<ViewMode>("editor");
  const [layers, setLayers] = useState<OrgLayerWithPositions[]>([]);
  const [unassignedMembers, setUnassignedMembers] = useState<OrgMember[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const isAdmin = role === "owner" || role === "admin";

  const fetchLayers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/org-layers");
      if (!res.ok) throw new Error("Failed to load org structure");
      const data = await res.json();
      setLayers(data.data?.layers ?? []);
      setUnassignedMembers(data.data?.unassigned_members ?? []);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchLayers();
  }, [fetchLayers]);

  // Refetch when returning from Manage view (member counts may be stale)
  function handleSetViewMode(mode: ViewMode) {
    if (prevViewMode === "manage" && mode !== "manage") {
      fetchLayers();
    }
    setPrevViewMode(viewMode);
    setViewMode(mode);
  }

  const realLayers = layers.filter((l) => l.id !== "__unassigned__");

  return (
    <div className="space-y-6">
      {/* Header: one title, the view switch on the right (EDGEX-211 step 4) */}
      <PageTitle
        description="Define layers and positions in your hierarchy"
        actions={
            <ViewSwitch
              aria-label="View"
              value={viewMode}
              onValueChange={(v) => handleSetViewMode(v as ViewMode)}
              items={[
                { value: "editor", icon: <ListIcon className="size-4" />, label: <span className="hidden sm:inline">Editor</span> },
                { value: "hierarchy", icon: <GitBranchIcon className="size-4" />, label: <span className="hidden sm:inline">Hierarchy</span> },
                { value: "manage", icon: <UsersIcon className="size-4" />, label: <span className="hidden sm:inline">Manage</span> },
              ]}
            />
        }
      >
        Org structure
      </PageTitle>

      {/* Empty state (before migration is applied) */}
      {!loading && !error && realLayers.length === 0 && viewMode !== "manage" && (
        <div className="bg-white rounded-lg border border-gray-200 p-12 text-center">
          <NetworkIcon className="w-12 h-12 text-gray-300 mx-auto mb-4" />
          <h3 className="text-lg font-semibold text-gray-900 mb-2">No layers yet</h3>
          <p className="text-sm text-gray-500 mb-4">
            {isAdmin
              ? "Start by adding your first organizational layer"
              : "Your org structure hasn't been set up yet"}
          </p>
          {isAdmin && (
            <button
              onClick={async () => {
                try {
                  await fetch("/api/v1/org-layers", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ name: "Leadership" }),
                  });
                  fetchLayers();
                } catch { /* noop */ }
              }}
              className="inline-flex items-center gap-2 px-4 py-2 bg-[#0f0f10] hover:bg-[#0f0f10]/90 rounded-lg text-sm font-medium text-white transition-colors"
            >
              <PlusIcon className="w-4 h-4" />
              Add first layer
            </button>
          )}
        </div>
      )}

      {/* Loading */}
      {loading && (
        <div className="bg-white rounded-lg border border-gray-200 p-8 text-center">
          <p className="text-sm text-gray-500">Loading…</p>
        </div>
      )}

      {/* Error */}
      {error && (
        <div className="bg-red-50 rounded-lg border border-red-200 p-6 text-center">
          <p className="text-sm text-red-600">{error}</p>
        </div>
      )}

      {/* Editor view */}
      {!loading && !error && viewMode === "editor" && (
        <OrgStructureEditor
          layers={layers}
          isAdmin={isAdmin}
          onRefetch={fetchLayers}
          unassignedMembers={unassignedMembers}
        />
      )}

      {/* Hierarchy view */}
      {!loading && !error && viewMode === "hierarchy" && (
        <OrgStructureHierarchy layers={layers} />
      )}

      {/* Manage view — TeamManagement embedded unchanged */}
      {viewMode === "manage" && (
        <TeamManagement
          role={role}
          tenantId={tenantId}
          userId={userId}
          industryId={industryId}
          maxBranches={maxBranches}
        />
      )}
    </div>
  );
}
