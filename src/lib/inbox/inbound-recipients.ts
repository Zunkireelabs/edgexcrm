import type { SupabaseClient } from "@supabase/supabase-js";
import { getTenantAdminRecipients } from "@/lib/notifications";
import { channelAcceptRequired, listInboxMemberIds, ownerOf } from "@/lib/inbox/claim";
import { isWaitingForPerson, isWebsiteChat } from "@/lib/inbox/claim-rules";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any>;

export interface InboundRecipientInput {
  tenantId: string;
  provider: string;
  assigneeType: string | null;
  assignedToUserId: string | null;
  leadId: string | null;
  /** WhatsApp only: the chat's channel, status and meta, to tell whether it is owned or waiting for a person. */
  channelId?: string | null;
  status?: string | null;
  meta?: unknown;
}

/**
 * Who gets the bell when a visitor/customer message arrives, and what it says.
 *
 * Website chat (needs accepting):
 *   - nobody owns it yet: EVERYONE who can open the Inbox is told ("waiting to accept"), so the first free person takes it;
 *   - someone owns it: ONLY the owner is told. The lead's counsellor and everyone else are left alone, so a chat has one voice.
 * Every other channel: unchanged. The assigned human, plus the lead's counsellor.
 * If that leaves nobody, the tenant's owners and admins are told.
 */
export async function resolveInboundRecipients(
  db: Db,
  input: InboundRecipientInput,
): Promise<{ userIds: string[]; title: string }> {
  const recipients = new Set<string>();
  let title = "New message";

  const chat = { assignee_type: input.assigneeType, assigned_to_user_id: input.assignedToUserId };
  const acceptRequired = input.provider === "whatsapp" && (await channelAcceptRequired(db, input.tenantId, input.provider, input.channelId ?? null));
  if (acceptRequired && ownerOf(chat)) {
    // Accepted: one voice, so only the owner is told.
    recipients.add(ownerOf(chat)!);
  } else if (isWaitingForPerson({ ...chat, provider: input.provider, status: input.status ?? "open", meta: input.meta }, acceptRequired)) {
    title = "WhatsApp chat · waiting for a counselor";
    (await listInboxMemberIds(db, input.tenantId)).forEach((id) => recipients.add(id));
  } else if (isWebsiteChat(input.provider)) {
    const owner = ownerOf(chat);
    if (owner) {
      recipients.add(owner);
    } else {
      title = "New website chat · waiting to accept";
      (await listInboxMemberIds(db, input.tenantId)).forEach((id) => recipients.add(id));
    }
  } else {
    if (input.assigneeType === "human" && input.assignedToUserId) recipients.add(input.assignedToUserId);

    if (input.leadId) {
      const { data: leadRow } = await db
        .from("leads")
        .select("assigned_to")
        .eq("id", input.leadId)
        .eq("tenant_id", input.tenantId)
        .is("deleted_at", null) // a deleted or merged lead counts as no lead
        .maybeSingle();
      const assignedTo = (leadRow as { assigned_to?: string | null } | null)?.assigned_to;
      if (assignedTo) recipients.add(assignedTo);
    }
  }

  // EDGEX-306: nobody who can't open the Inbox gets the message text, the assignee and the lead's counsellor included.
  if (recipients.size > 0) {
    const allowed = new Set(await listInboxMemberIds(db, input.tenantId));
    for (const id of recipients) if (!allowed.has(id)) recipients.delete(id);
  }

  if (recipients.size === 0) {
    (await getTenantAdminRecipients(db, input.tenantId)).forEach((id) => recipients.add(id));
  }

  return { userIds: [...recipients], title };
}
