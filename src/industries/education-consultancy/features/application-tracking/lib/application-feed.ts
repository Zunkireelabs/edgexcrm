import type { LeadActivity } from "@/lib/supabase/queries";
import type { FeedItem } from "../../lead-detail/lib/activity-merge";
import { getDescription, isHiddenUpdate } from "../components/application-activity-timeline";

/**
 * The application's audit trail as rows of the SAME feed the lead page's Activity tab renders (FeedItem), so the
 * lead page's ActivityTab / Timeline can show it unchanged. Only what exists for an application is shown:
 * created, stage changes, notes, field updates. No calls/emails/check-ins are invented here.
 */
export function applicationFeed(
  timeline: readonly LeadActivity[],
  names: Record<string, string>,
  emails: Record<string, string>,
): FeedItem[] {
  return [...timeline]
    // EDGEX-230: an update row that only changed the hidden offer_type (an Undo restore) is not shown.
    .filter((a) => !isHiddenUpdate(a))
    .sort((a, b) => b.created_at.localeCompare(a.created_at))
    .map<FeedItem>((a) => {
      const actorName = a.user_id ? names[a.user_id] ?? emails[a.user_id] ?? null : null;
      const isNote = a.action === "application.note_added";
      const kind = isNote ? "note" : a.action === "application.stage_changed" ? "stage" : a.action === "application.created" ? "created" : "update";
      const noteBody = isNote ? ((a.changes?.note?.new as string | undefined) ?? null) : null;
      const verb = isNote ? "added a note" : getDescription(a, emails);
      return {
        id: a.id, at: a.created_at, actor_id: a.user_id, actor_name: actorName, source: a.user_id ? null : "System",
        kind, verb, object: null, snippet: noteBody,
      };
    });
}
