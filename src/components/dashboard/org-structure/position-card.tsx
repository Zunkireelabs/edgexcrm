"use client";

import { useState } from "react";
import {
  UserIcon,
  TrashIcon,
  CaretDownIcon,
  CaretUpIcon,
  XIcon,
  UserPlusIcon,
} from "@/components/icons";
import { cn } from "@/lib/utils";
import { MemberAvatar } from "@/components/ui/member-avatar";
import type { Position } from "@/types/database";
import type { OrgMember } from "./types";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const tierColors: Record<string, string> = {
  owner: "bg-amber-100 text-amber-800",
  admin: "bg-blue-100 text-blue-800",
  member: "bg-gray-100 text-gray-600",
  counselor: "bg-gray-100 text-gray-600",
  viewer: "bg-gray-100 text-gray-600",
};

const roleColors: Record<string, string> = {
  owner: "bg-amber-100 text-amber-800",
  admin: "bg-blue-100 text-blue-800",
  counselor: "bg-purple-100 text-purple-800",
  viewer: "bg-gray-100 text-gray-600",
};

interface PositionCardProps {
  position: Position & { member_count: number; members: OrgMember[] };
  showDelete?: boolean;
  onDelete?: () => void;
  compact?: boolean;
  isAdmin?: boolean;
  assignablePositions?: { id: string; name: string }[];
  unassignedMembers?: OrgMember[];
  onMoveMember?: (userId: string, positionId: string) => void;
  onRemoveMember?: (userId: string) => void;
  onAssignMember?: (userId: string, positionId: string) => void;
}

export function PositionCard({
  position,
  showDelete,
  onDelete,
  compact,
  isAdmin,
  assignablePositions = [],
  unassignedMembers = [],
  onMoveMember,
  onRemoveMember,
  onAssignMember,
}: PositionCardProps) {
  const [expanded, setExpanded] = useState(false);

  const tierColor = tierColors[position.base_tier] ?? "bg-gray-100 text-gray-600";
  const members = position.members ?? [];
  const visible = members.slice(0, 4);
  const overflow = members.length > 4 ? members.length - 4 : 0;

  const canExpand = !compact && (members.length > 0 || (isAdmin && unassignedMembers.length > 0));

  return (
    <div className={cn(
      "group relative flex flex-col items-center border-2 border-gray-200 bg-white rounded-lg transition-all hover:shadow-md hover:border-gray-300",
      compact ? "p-3 min-w-[120px]" : "p-4 min-w-[140px]",
      expanded && !compact && "border-gray-300 shadow-md"
    )}>
      {showDelete && !position.is_system && (
        <button
          onClick={(e) => { e.stopPropagation(); onDelete?.(); }}
          className="absolute -top-2 -right-2 p-1 bg-red-500 text-white rounded-full opacity-0 group-hover:opacity-100 transition-opacity"
        >
          <TrashIcon className="w-3 h-3" />
        </button>
      )}

      <UserIcon className="w-5 h-5 text-gray-600 mb-2" />
      <p className="text-sm font-semibold text-gray-700 text-center">{position.name}</p>
      <span className={cn("mt-1 text-[10px] font-medium px-2 py-0.5 rounded-full", tierColor)}>
        {position.base_tier}
      </span>

      {/* Face-pile row */}
      {(members.length > 0 || canExpand) && (
        <div className="flex items-center gap-1 mt-2">
          {members.length > 0 && (
            <>
              <div className="flex -space-x-1.5">
                {visible.map((m) => (
                  <div key={m.user_id} title={m.name || m.email} className="ring-1 ring-white rounded-full">
                    <MemberAvatar userId={m.user_id} name={m.name || m.email} size={20} />
                  </div>
                ))}
                {overflow > 0 && (
                  <div className="w-5 h-5 rounded-full bg-gray-200 flex items-center justify-center text-[9px] text-gray-600 ring-1 ring-white">
                    +{overflow}
                  </div>
                )}
              </div>
              {!compact && (
                <span className="text-[10px] text-gray-500">
                  {members.length} member{members.length !== 1 ? "s" : ""}
                </span>
              )}
            </>
          )}
          {canExpand && (
            <button
              onClick={() => setExpanded((v) => !v)}
              className="p-0.5 hover:bg-gray-100 rounded"
              title={expanded ? "Collapse" : "Expand"}
            >
              {expanded
                ? <CaretUpIcon className="w-3 h-3 text-gray-500" />
                : <CaretDownIcon className="w-3 h-3 text-gray-500" />}
            </button>
          )}
        </div>
      )}

      {/* Expanded roster */}
      {expanded && !compact && (
        <div className="mt-3 w-full border-t border-gray-100 pt-3 space-y-2">
          <p className="text-[10px] text-gray-400 italic">
            Changing a position updates this person&apos;s access.
          </p>

          {members.map((m) => (
            <div key={m.user_id} className="flex items-center gap-1.5 w-full">
              <span title={m.name || m.email} className="shrink-0 inline-flex">
                <MemberAvatar userId={m.user_id} name={m.name || m.email} size={24} />
              </span>
              <span className="text-xs text-gray-700 flex-1 truncate min-w-0">{m.name || m.email}</span>
              <span className={cn(
                "text-[9px] font-medium px-1.5 py-0.5 rounded-full shrink-0",
                roleColors[m.role] ?? "bg-gray-100 text-gray-600"
              )}>
                {m.role}
              </span>
              {isAdmin && (
                <>
                  {/* value stays "" (an action menu): the trigger keeps showing "Move to…" after a pick */}
                  <Select value="" onValueChange={(v) => onMoveMember?.(m.user_id, v)}>
                    <SelectTrigger aria-label="Move to role" title="Move to role" size="sm" className="h-6 w-auto gap-1 px-1.5 text-[11px] text-black/[.56]"><SelectValue placeholder="Move to…" /></SelectTrigger>
                    <SelectContent>
                      {assignablePositions
                        .filter((p) => p.id !== position.id)
                        .map((p) => (
                          <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                  <button
                    onClick={() => onRemoveMember?.(m.user_id)}
                    className="p-0.5 hover:bg-red-100 rounded shrink-0"
                    title="Remove from team"
                  >
                    <XIcon className="w-3 h-3 text-red-500" />
                  </button>
                </>
              )}
            </div>
          ))}

          {/* Assign unassigned member into this position */}
          {isAdmin && unassignedMembers.length > 0 && (
            <div className="flex items-center gap-1.5 w-full pt-1 border-t border-gray-100">
              <UserPlusIcon className="w-3 h-3 text-gray-400 shrink-0" />
              <Select value="" onValueChange={(v) => onAssignMember?.(v, position.id)}>
                <SelectTrigger aria-label="Assign member" size="sm" className="h-6 min-w-0 flex-1 gap-1 px-1.5 text-[11px] text-black/[.56]"><SelectValue placeholder="+ assign member…" /></SelectTrigger>
                <SelectContent>
                  {unassignedMembers.map((m) => (
                    <SelectItem key={m.user_id} value={m.user_id}>{m.name || m.email}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
