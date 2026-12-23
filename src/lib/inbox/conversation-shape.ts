// The ONE chat row a browser may receive: the list, the first page load, the single chat and the reply to an update.
// Every field is named, so a new column stays on the server until someone adds it here on purpose.
// `external_contact_id` must never be sent: a WhatsApp contact id is usually the student's phone number.
import type { SupabaseClient } from "@supabase/supabase-js";
import { canAccessPipeline, type ResolvedPermissions } from "@/lib/api/permissions";
import { showStuckAsUnassigned } from "@/lib/inbox/claim";
import { attachLeadStages } from "@/lib/inbox/lead-stage";
import { canSeeLinkedLead, type InboxScopeAuth, type InboxScopeClients } from "@/lib/inbox/scope";
import { logger } from "@/lib/logger";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any>;
type Row = Record<string, unknown>;

/** Sent as lead_id when the viewer can't open the lead: a tab still running old code then offers no "Convert to lead". */
export const HIDDEN_LEAD_ID = "hidden";

interface LinkedLead {
  id: string;
  first_name: string | null;
  last_name: string | null;
  phone: string | null;
  email: string | null;
  pipeline_id: string | null;
}

export interface ChatViewer {
  tenantId: string;
  role: string;
  permissions: ResolvedPermissions;
}

function mayOpenPipeline(p: ResolvedPermissions, pipelineId: string | null): boolean {
  return !pipelineId || canAccessPipeline(p, pipelineId);
}

/** May this viewer open this (live) lead: the lead scope rule AND their pipeline access, as the lead API checks. */
export async function canOpenLead(clients: InboxScopeClients, auth: InboxScopeAuth, leadId: string): Promise<boolean> {
  if (!(await canSeeLinkedLead(clients, auth, leadId))) return false;
  const { data } = await clients.service.from("leads").select("pipeline_id").eq("id", leadId).eq("tenant_id", auth.tenantId).is("deleted_at", null).maybeSingle();
  return !!data && mayOpenPipeline(auth.permissions, (data as { pipeline_id: string | null }).pipeline_id);
}

function pick(row: Row) {
  const meta = (row.meta ?? {}) as Row;
  const channel = row.inbox_channels as Row | null | undefined;
  return {
    id: row.id,
    channel_id: row.channel_id,
    provider: row.provider,
    status: row.status,
    contact_display_name: row.contact_display_name,
    contact_phone: row.contact_phone,
    last_message_at: row.last_message_at,
    last_message_preview: row.last_message_preview,
    last_message_direction: row.last_message_direction,
    unread_count: row.unread_count,
    assignee_type: row.assignee_type,
    assigned_to_user_id: row.assigned_to_user_id,
    ai_autonomy: row.ai_autonomy,
    stage_tag: row.stage_tag,
    snoozed_until: row.snoozed_until,
    meta: {
      ...(meta.contact_email !== undefined && { contact_email: meta.contact_email }),
      ...(meta.needs_human !== undefined && { needs_human: meta.needs_human }),
    },
    inbox_channels: channel
      ? {
          id: channel.id,
          provider: channel.provider,
          display_name: channel.display_name,
          external_account_id: channel.external_account_id,
          accept_required: channel.accept_required,
        }
      : null,
  };
}

/**
 * `visibleLeadIds` is who the viewer's lead scope lets them open (null = every lead). A lead they can't open is sent as
 * `linked` with no details; a deleted or merged lead counts as no lead.
 */
export async function toClientConversations(db: Db, viewer: ChatViewer, rows: Row[], visibleLeadIds: string[] | null) {
  const shown = await showStuckAsUnassigned(db, viewer.tenantId, rows);
  const staged = await attachLeadStages(shown, { db, tenantId: viewer.tenantId, role: viewer.role, visibleLeadIds });

  const leadIds = Array.from(new Set(staged.map((c) => c.lead_id as string | null).filter((id): id is string => !!id)));
  const leads = new Map<string, LinkedLead>();
  let unreadable = false;
  if (leadIds.length > 0) {
    const { data, error } = await db
      .from("leads")
      .select("id, first_name, last_name, phone, email, pipeline_id")
      .eq("tenant_id", viewer.tenantId)
      .is("deleted_at", null)
      .in("id", leadIds);
    if (error) {
      logger.warn({ err: error.message }, "inbox: linked leads could not be read");
      unreadable = true; // fail closed: still "linked", no details, no Convert
    }
    for (const l of (data ?? []) as LinkedLead[]) leads.set(l.id, l);
  }
  const visible = visibleLeadIds ? new Set(visibleLeadIds) : null;

  return staged.map((row) => {
    const leadId = (row.lead_id as string | null) ?? null;
    const lead = leadId ? leads.get(leadId) : undefined;
    const linked = !!lead || (!!leadId && unreadable);
    const open = !!lead && (!visible || visible.has(lead.id)) && mayOpenPipeline(viewer.permissions, lead.pipeline_id);
    const stage = (row as Row).lead_stage;
    return {
      ...pick(row),
      linked,
      lead_id: !linked ? null : open ? leadId : HIDDEN_LEAD_ID,
      leads: open ? { id: lead.id, first_name: lead.first_name, last_name: lead.last_name, phone: lead.phone, email: lead.email } : null,
      ...(linked && stage !== undefined && { lead_stage: open ? stage : { name: null, slug: null, color: null } }),
    };
  });
}
