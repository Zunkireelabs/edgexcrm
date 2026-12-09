"use client";

import type { LeadActivity } from "@/lib/supabase/queries";
import { formatDateTime } from "@/lib/date";

interface ApplicationActivityTimelineProps {
  timeline: LeadActivity[];
  teamMemberEmails: Record<string, string>;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-12-09" -> "Dec 9" (no Date object, so no timezone shift). */
function shortDate(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(ymd);
  return m ? `${MONTHS[Number(m[2]) - 1] ?? m[2]} ${Number(m[3])}` : ymd;
}

/**
 * An update row whose only changed field is the hidden offer_type (e.g. an Undo that restores it) would read as a bare
 * "Application updated" right after the stage change: it is not rendered at all (the audit row itself is kept).
 */
export function isHiddenUpdate(activity: LeadActivity): boolean {
  if (activity.action !== "application.updated") return false;
  const patch = (activity.changes || {}).patch?.new as Record<string, unknown> | null | undefined;
  if (!patch) return false;
  const fields = Object.keys(patch).filter((k) => k !== "updated_at");
  return fields.length > 0 && fields.every((k) => k === "offer_type");
}

export function getDescription(activity: LeadActivity, teamEmails: Record<string, string>): string {
  const changes = activity.changes || {};

  if (activity.action === "application.created") return "Application created";

  if (activity.action === "application.deleted") return "Application deleted";

  if (activity.action === "application.stage_changed") {
    const newStage = changes.patch?.new as Record<string, unknown> | null;
    // Offer type is hidden in the UI (EDGEX-230): changes.offer_follow stays in the audit row as data only, never printed.
    // EDGEX-233: the server filled in the Applied date because the application reached the submit stage.
    const applied = changes.applied_follow?.new as string | null | undefined;
    const appliedNote = applied ? ` · Applied date set to ${shortDate(applied)}` : "";
    if (newStage?.status) return `Stage changed to "${newStage.status}"${appliedNote}`;
    return `Stage changed${appliedNote}`;
  }

  if (activity.action === "application.note_added") {
    const content = changes.note?.new as string | undefined;
    if (!content) return "Note added";
    const trimmed = content.length > 140 ? `${content.slice(0, 140)}…` : content;
    return `Note added: "${trimmed}"`;
  }

  if (activity.action === "application.updated") {
    const patch = changes.patch?.new as Record<string, unknown> | null;
    if (!patch) return "Application updated";
    // offer_type is never named (hidden field): an explicit edit of it, e.g. an Undo restore, is not a visible change.
    const fields = Object.keys(patch).filter((k) => k !== "updated_at" && k !== "offer_type");
    if (fields.length === 0) return "Application updated";
    if (fields.length === 1) {
      const label = FIELD_LABELS[fields[0]] ?? fields[0].replace(/_/g, " ");
      return `Updated ${label}`;
    }
    return `Updated ${fields.length} fields`;
  }

  const userEmail = activity.user_id ? teamEmails[activity.user_id] : null;
  void userEmail;
  return activity.action.replace("application.", "").replace(/_/g, " ");
}

const FIELD_LABELS: Record<string, string> = {
  university_name: "university",
  program_name: "program",
  intake_term: "intake term",
  country: "country",
  offer_letter_url: "offer letter URL",
  application_deadline: "deadline",
  application_fee_paid: "application fee",
  tuition_fee: "tuition fee",
  deposit_paid: "deposit",
  notes: "notes",
  assigned_to: "assignee",
};

export function formatTime(dateString: string): string {
  return formatDateTime(dateString);
}

export function ApplicationActivityTimeline({
  timeline,
  teamMemberEmails,
}: ApplicationActivityTimelineProps) {
  const visible = timeline.filter((a) => !isHiddenUpdate(a));
  if (visible.length === 0) {
    return (
      <p className="text-sm text-muted-foreground text-center py-6">
        No activity recorded yet.
      </p>
    );
  }

  return (
    <div className="space-y-1">
      {visible.map((activity) => {
        const description = getDescription(activity, teamMemberEmails);
        const userEmail = activity.user_id ? teamMemberEmails[activity.user_id] : null;
        const isStageChange = activity.action === "application.stage_changed";

        return (
          <div key={activity.id} className="flex items-start gap-2 py-1 text-sm">
            <div
              className={`h-2 w-2 rounded-full shrink-0 mt-1.5 ${
                isStageChange ? "bg-primary" : "bg-gray-300"
              }`}
            />
            <div className="flex-1 min-w-0">
              <span className="text-foreground">{description}</span>
              <span className="text-muted-foreground mx-1">·</span>
              <span className="text-muted-foreground">{formatTime(activity.created_at)}</span>
              {userEmail && (
                <>
                  <span className="text-muted-foreground mx-1">·</span>
                  <span className="text-muted-foreground truncate">{userEmail}</span>
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
