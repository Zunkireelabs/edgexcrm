import { createServiceClient } from "@/lib/supabase/server";
import { scopedClient } from "@/lib/supabase/scoped";
import { isOwnBranchContact, type AuthContext } from "@/lib/api/auth";
import { canViewLead, type ViewableLead } from "@/lib/ai/tools/universal/lib/lead-visibility";
import { createNotificationsExcept, NotificationTypes } from "@/lib/notifications";
import { createAuditLog } from "@/lib/api/audit";
import { createRequestLogger } from "@/lib/logger";
import { touchLeadUpdatedAt } from "@/lib/leads/touch-updated-at";
import { getMentionableUserIds } from "@/lib/leads/mentionable-users";

export interface CreateLeadNoteInput {
  content: string;
  /** Never populated by AI tools — mentions notify other humans and the model has no business inventing that list. */
  mentionedUserIds?: string[];
  createdVia?: "human" | "ai_assistant";
  aiToolCallId?: string | null;
}

export interface CreateLeadNoteOpts {
  requestId: string;
}

export type CreateLeadNoteOutcome =
  | { kind: "not_found" }
  | { kind: "validation"; errors: Record<string, string[]> }
  | { kind: "db_error"; error: unknown }
  | { kind: "ok"; note: Record<string, unknown> };

/**
 * The core of `POST /api/v1/leads/[id]/notes` (previously inline in the
 * route), extracted so the create_lead_note AI write tool (Phase 4C) can call
 * the exact same governance/side-effect pipeline instead of reimplementing
 * it. Kept behavior-identical to the pre-extraction route — see
 * route.test.ts for the REST-parity gate.
 *
 * Deliberately still uses createServiceClient() + manual .eq("tenant_id", ...)
 * filters (not scopedClient) — same sanctioned-legacy reasoning as
 * apply-lead-patch.ts, see BRIEF-PHASE-4C-NOTE-AND-KB-WRITES.md §2.
 */
/** The note's first ~80 characters on one line, for the mention notification. */
export function noteSnippet(content: string, max = 80): string {
  const oneLine = content.replace(/\s+/g, " ").trim();
  return oneLine.length <= max ? oneLine : `${oneLine.slice(0, max - 1).trimEnd()}…`;
}

export async function createLeadNote(
  auth: AuthContext,
  leadId: string,
  input: CreateLeadNoteInput,
  opts: CreateLeadNoteOpts,
): Promise<CreateLeadNoteOutcome> {
  const { requestId } = opts;
  const createdVia = input.createdVia ?? "human";
  const aiToolCallId = input.aiToolCallId ?? null;
  const mentionedUserIds = input.mentionedUserIds ?? [];

  const log = createRequestLogger({
    requestId,
    method: "POST",
    path: `/api/v1/leads/${leadId}/notes`,
  });

  const supabase = await createServiceClient();

  const { data: lead } = await supabase
    .from("leads")
    .select("id, first_name, last_name, assigned_to, branch_id, pipeline_id, list_id, tags")
    .eq("id", leadId)
    .eq("tenant_id", auth.tenantId)
    .is("deleted_at", null)
    .single();

  if (!lead) return { kind: "not_found" };

  // Anyone who can see the lead (same rule as GET /api/v1/leads/[id], collaborators
  // included) may add a note. Exception: walk-in "other" contacts are writable by
  // any user in their branch.
  const db = await scopedClient(auth);
  if (!isOwnBranchContact(auth, lead) && !(await canViewLead(db, auth, lead as ViewableLead)))
    return { kind: "not_found" };

  const content = input.content.trim();
  if (!content) {
    return { kind: "validation", errors: { content: ["Note content is required"] } };
  }

  const { data: note, error } = await supabase
    .from("lead_notes")
    .insert({
      lead_id: leadId,
      user_id: auth.userId,
      user_email: auth.email,
      content,
      created_via: createdVia,
      ai_tool_call_id: aiToolCallId,
    })
    .select()
    .single();

  if (error || !note) {
    log.error({ err: error }, "Failed to create note");
    return { kind: "db_error", error };
  }

  // Record the note in the lead's System Activity timeline (audit_logs).
  await createAuditLog({
    tenantId: auth.tenantId,
    userId: auth.userId,
    action: "lead.note_added",
    entityType: "lead",
    entityId: leadId,
    changes: { note_id: { old: null, new: note.id } },
    requestId,
  });

  // Keep "Updated At" reflecting real activity, not just direct field edits.
  await touchLeadUpdatedAt(supabase, auth.tenantId, leadId);

  // Notify mentioned users — only those the @ list offers for this lead
  // (getMentionableUserIds: branch members ∪ assignees ∪ collaborators);
  // never trust the client's id list blindly.
  if (mentionedUserIds.length > 0) {
    // On a failed lookup the note is still saved; only the notifications are skipped.
    const validIds = await getMentionableUserIds(db, lead).then(
      (ids) => new Set(ids),
      (err) => {
        log.error({ err }, "Mention check failed; note saved without notifications");
        return new Set<string>();
      },
    );
    const toNotify = mentionedUserIds.filter((uid) => validIds.has(uid));

    if (toNotify.length > 0) {
      // Resolve the author's display name for the message.
      const { data: authorData } = await supabase.auth.admin.getUserById(auth.userId);
      const meta = authorData?.user?.user_metadata as Record<string, unknown> | undefined;
      const authorName =
        (meta?.name as string) || (meta?.full_name as string) || auth.email || "Someone";
      const leadName =
        [lead.first_name, lead.last_name].filter(Boolean).join(" ") || "a lead";

      await createNotificationsExcept(
        auth.userId,
        toNotify.map((uid) => ({
          tenantId: auth.tenantId,
          userId: uid,
          type: NotificationTypes.NOTE_MENTION,
          title: `${authorName} mentioned you`,
          message: `on ${leadName}: "${noteSnippet(content)}"`,
          link: `/leads/${leadId}`,
        }))
      );
    }
  }

  return { kind: "ok", note };
}
