"use client";

import { composeOrMailto } from "@/industries/_shared/features/email/lib/compose-bus";
import { useState } from "react";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import Link from "next/link";
import type { PipelineLead } from "@/types/database";
import {
  ClockIcon,
  DotsThreeIcon,
  EnvelopeSimpleIcon,
  PhoneIcon,
  ArrowSquareOutIcon,
  UserIcon,
  ArrowsLeftRightIcon,
  CheckSquareIcon,
  ListChecksIcon,
  PaperclipIcon,
  FlameIcon,
  SunIcon,
  SnowflakeIcon,
} from "@/components/icons";
import { MoveToPipelineModal } from "./MoveToPipelineModal";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { toast } from "sonner";
import { formatDateTime } from "@/lib/date";

interface LeadCardProps {
  lead: PipelineLead;
  disabled: boolean;
  pipelineId?: string;
  onMovedToPipeline?: (leadId: string) => void;
  /** Resolved display name for lead.assigned_to (KanbanBoard/PipelineColumn build the
   * id->name map once from teamMembersData) — PIPELINE-CARD-REDESIGN. */
  assigneeName?: string;
}

const AVATAR_COLORS = [
  { bg: "#e8f1fb", fg: "#1f5d94" },
  { bg: "#efeafc", fg: "#5b47d6" },
  { bg: "#e9f6ef", fg: "#127a4a" },
  { bg: "#fdf3e3", fg: "#a15c07" },
  { bg: "#fdeeec", fg: "#b42318" },
  { bg: "#e6f6f8", fg: "#0e7490" },
];

function colorFor(name: string): { bg: string; fg: string } {
  let hash = 0;
  for (let i = 0; i < name.length; i++) hash = name.charCodeAt(i) + ((hash << 5) - hash);
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length];
}

const PRIORITY_STYLES: Record<string, { label: string; icon: typeof FlameIcon; bg: string; text: string }> = {
  hot: { label: "Hot", icon: FlameIcon, bg: "bg-red-100 dark:bg-red-900/30", text: "text-red-700 dark:text-red-400" },
  warm: { label: "Warm", icon: SunIcon, bg: "bg-amber-100 dark:bg-amber-900/30", text: "text-amber-700 dark:text-amber-400" },
  cold: { label: "Cold", icon: SnowflakeIcon, bg: "bg-sky-100 dark:bg-sky-900/30", text: "text-sky-700 dark:text-sky-400" },
};

function getDaysInStage(dateString: string): number {
  const diff = Date.now() - new Date(dateString).getTime();
  return Math.floor(diff / (1000 * 60 * 60 * 24));
}

function getUrgencyStyles(days: number): string {
  if (days >= 7) return "bg-[#fdeeec] text-[#b42318]";
  if (days >= 3) return "bg-[#fdf3e3] text-[#a15c07]";
  return "text-[rgba(0,0,0,.63)]";
}

/** First letter of the first and last word ("Priya Sharma" → "PS"; one word → one letter). */
function getInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "";
  const first = words[0][0].toUpperCase();
  return words.length > 1 ? first + words[words.length - 1][0].toUpperCase() : first;
}

/** Relative "1m / 30m / 2h / 5d" — last-changed (any field), distinct from the stage-age badge. */
function formatRelativeTime(dateString: string): string {
  const diffMs = Date.now() - new Date(dateString).getTime();
  const minutes = Math.floor(diffMs / (1000 * 60));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  return `${days}d`;
}

export function LeadCard({ lead, disabled, pipelineId, onMovedToPipeline, assigneeName }: LeadCardProps) {
  const [moveModalOpen, setMoveModalOpen] = useState(false);
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: lead.id,
    disabled,
  });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  const fullName = [lead.first_name, lead.last_name].filter(Boolean).join(" ") || "Unknown";
  const subtitleParts = [lead.country, lead.phone].filter(Boolean);
  const days = getDaysInStage(lead.stage_changed_at);
  const urgencyStyles = getUrgencyStyles(days);
  // The avatar belongs to the assignee (not the lead): initials and colour come from the assignee name.
  const avatarColors = colorFor(assigneeName ?? "");
  const priority = lead.ai_priority ? PRIORITY_STYLES[lead.ai_priority] : null;
  const attachmentCount = Object.keys(lead.file_urls || {}).length;
  const hasChecklist = (lead.checklist_total ?? 0) > 0;
  const hasTasks = (lead.task_total ?? 0) > 0;

  const copyToClipboard = (text: string, label: string) => {
    navigator.clipboard.writeText(text);
    toast.success(`${label} copied to clipboard`);
  };

  const handleEmailClick = () => {
    if (lead.email) void composeOrMailto({ to: lead.email, leadId: lead.id, firstName: lead.first_name, lastName: lead.last_name });
  };

  const handlePhoneClick = () => {
    if (lead.phone) window.location.href = `tel:${lead.phone}`;
  };

  const avatarLook = lead.assigned_to && assigneeName ? undefined : "bg-[#f6f7f9] text-[#9a9ea5]";
  const avatarStyle = lead.assigned_to && assigneeName ? { background: avatarColors.bg, color: avatarColors.fg } : undefined;
  const avatarInner = lead.assigned_to && assigneeName ? getInitials(assigneeName) : <UserIcon className="h-[11px] w-[11px]" />;

  return (
    <div
      ref={setNodeRef}
      style={{ ...style, boxShadow: "0 0 0 1px rgba(0,0,0,.06)" }}
      {...attributes}
      {...listeners}
      className={`group shrink-0 rounded-[12px] bg-white transition-shadow ${
        isDragging
          ? "opacity-50"
          : "hover:!shadow-[0_0_0_1px_rgba(0,0,0,.1),0_1px_2px_rgba(0,0,0,.05)]"
      } ${disabled ? "cursor-default" : "cursor-grab active:cursor-grabbing"}`}
    >
      {/* Header: Name + Actions */}
      <div className="flex items-center gap-2 pt-[10px] pb-[6px] pr-1 pl-3">
        <Link
          href={`/leads/${lead.id}`}
          prefetch={false}
          className="block min-w-0 flex-1 truncate text-[14px] leading-[1.4] font-medium text-[#101112] hover:underline"
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          {fullName}
        </Link>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              className="-my-1.5 ml-auto inline-flex size-8 shrink-0 items-center justify-center rounded-[8px] text-[#9a9ea5] opacity-0 transition-opacity group-hover:opacity-100 hover:bg-black/5 hover:text-[#101112] focus-visible:opacity-100 data-[state=open]:opacity-100"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={(e) => e.stopPropagation()}
            >
              <DotsThreeIcon className="size-[15px]" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-44">
            <DropdownMenuItem asChild>
              <Link href={`/leads/${lead.id}`} prefetch={false}>
                <ArrowSquareOutIcon className="mr-2 h-4 w-4" />
                View details
              </Link>
            </DropdownMenuItem>
            {pipelineId && onMovedToPipeline && (
              <DropdownMenuItem onClick={() => setMoveModalOpen(true)}>
                <ArrowsLeftRightIcon className="mr-2 h-4 w-4" />
                Move to Pipeline
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            {lead.phone && (
              <DropdownMenuItem onClick={handlePhoneClick}>
                <PhoneIcon className="mr-2 h-4 w-4" />
                Call {lead.phone}
              </DropdownMenuItem>
            )}
            {lead.email && (
              <DropdownMenuItem onClick={handleEmailClick}>
                <EnvelopeSimpleIcon className="mr-2 h-4 w-4" />
                Email {lead.email}
              </DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
            {lead.email && (
              <DropdownMenuItem onClick={() => copyToClipboard(lead.email!, "Email")}>
                <EnvelopeSimpleIcon className="mr-2 h-4 w-4" />
                Copy email
              </DropdownMenuItem>
            )}
            {lead.phone && (
              <DropdownMenuItem onClick={() => copyToClipboard(lead.phone!, "Phone")}>
                <PhoneIcon className="mr-2 h-4 w-4" />
                Copy phone
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      {subtitleParts.length > 0 && (
        <div className="flex min-w-0 items-center gap-2 px-3 py-[3px] text-[13px] leading-[1.4] text-[#6b6f76]">
          <PhoneIcon className="h-[14px] w-[14px] shrink-0 text-[#9a9ea5]" />
          <span className="truncate">{subtitleParts.join(" · ")}</span>
        </div>
      )}
      {lead.email && (
        <div className="flex min-w-0 items-center gap-2 px-3 py-[3px] text-[13px] leading-[1.4] text-[#6b6f76]">
          <EnvelopeSimpleIcon className="h-[14px] w-[14px] shrink-0 text-[#9a9ea5]" />
          <span className="truncate">{lead.email}</span>
        </div>
      )}

      {/* Assignee row */}
      <div className="flex items-center justify-between gap-2 px-3 py-[3px] text-[13px] leading-[1.4] text-[#2b2d2f]">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={`inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full text-[9px] font-semibold tracking-[.02em] ${avatarLook ?? ""}`}
            style={avatarStyle}
            title={assigneeName ?? (lead.assigned_to ? "Assigned" : "Unassigned")}
          >
            {avatarInner}
          </span>
          <span className={`truncate ${lead.assigned_to ? "" : "text-[rgba(0,0,0,.42)]"}`}>
            {lead.assigned_to ? assigneeName ?? "Assigned" : "Unassigned"}
          </span>
        </div>

        {priority && (
          <div className={`inline-flex h-5 shrink-0 items-center gap-1 rounded-[6px] px-[7px] text-[11.5px] font-medium ${priority.bg} ${priority.text}`}>
            <priority.icon className="h-3 w-3" />
            {priority.label}
          </div>
        )}
      </div>

      {/* Footer: activity + checklist + attachments */}
      <div className="mt-[6px] flex items-center justify-between gap-3 pt-2 pr-[10px] pb-[9px] pl-3 text-[12px] text-[#9a9ea5] tabular-nums">
        <div className="flex items-center gap-3">
          <div className={`inline-flex h-5 items-center gap-1 rounded-[6px] px-1.5 font-medium ${urgencyStyles}`}>
            <ClockIcon className="h-3 w-3" />
            <span>{days === 0 ? "Today" : `${days}d`}</span>
          </div>

          {hasChecklist && (
            <div className="flex items-center gap-1">
              <CheckSquareIcon className="h-[13px] w-[13px]" />
              <span>{lead.checklist_completed}/{lead.checklist_total}</span>
            </div>
          )}

          {hasTasks && (
            <div className="flex items-center gap-1">
              <ListChecksIcon className="h-[13px] w-[13px]" />
              <span>{lead.task_completed}/{lead.task_total}</span>
            </div>
          )}

          {attachmentCount > 0 && (
            <div className="flex items-center gap-1">
              <PaperclipIcon className="h-[13px] w-[13px]" />
              <span>{attachmentCount}</span>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <span title={`Last changed ${formatDateTime(lead.updated_at)}`}>
            {formatRelativeTime(lead.updated_at)}
          </span>
          <span
            className={`inline-flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded-full text-[9px] font-semibold tracking-[.02em] ${avatarLook ?? ""}`}
            style={avatarStyle}
          >
            {avatarInner}
          </span>
        </div>
      </div>

      {/* Move to Pipeline Modal */}
      {pipelineId && onMovedToPipeline && (
        <MoveToPipelineModal
          open={moveModalOpen}
          onClose={() => setMoveModalOpen(false)}
          lead={lead}
          currentPipelineId={pipelineId}
          onMoved={onMovedToPipeline}
        />
      )}
    </div>
  );
}
