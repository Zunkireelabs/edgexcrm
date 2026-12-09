"use client";

import { MemberAvatar } from "@/components/ui/member-avatar";
import type { OrgMember } from "./types";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

interface UnassignedMembersTrayProps {
  members: OrgMember[];
  assignablePositions: { id: string; name: string }[];
  onAssignMember: (userId: string, positionId: string) => void;
  isAdmin: boolean;
}

export function UnassignedMembersTray({
  members,
  assignablePositions,
  onAssignMember,
  isAdmin,
}: UnassignedMembersTrayProps) {
  if (members.length === 0) return null;

  return (
    <div className="bg-white rounded-xl border border-dashed border-gray-300 overflow-hidden">
      <div className="px-5 py-3 bg-gray-50 border-b border-gray-200">
        <p className="text-[14px] font-medium leading-5 text-black/[.63]">
          Unassigned members
        </p>
      </div>
      <div className="p-5">
        <div className="flex flex-wrap gap-3">
          {members.map((m) => (
            <div
              key={m.user_id}
              className="flex items-center gap-2 px-3 py-2 rounded-lg border border-gray-200 bg-gray-50"
            >
              <span title={m.name || m.email} className="shrink-0 inline-flex">
                <MemberAvatar userId={m.user_id} name={m.name || m.email} size={24} />
              </span>
              <span className="text-xs text-gray-700">{m.name || m.email}</span>
              {isAdmin && assignablePositions.length > 0 && (
                <Select value="" onValueChange={(v) => onAssignMember(m.user_id, v)}>
                  <SelectTrigger aria-label="Assign to role" size="sm" className="h-6 w-auto gap-1 px-1.5 text-[11px] text-black/[.56]"><SelectValue placeholder="Assign to role…" /></SelectTrigger>
                  <SelectContent>
                    {assignablePositions.map((p) => (
                      <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
