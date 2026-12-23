// "Convert to lead" from a chat, done on the server with the chat's real phone and email. A match is linked and left
// unchanged; a dead (deleted or merged) link is replaced. Who may call it is the route's job.
import type { createServiceClient } from "@/lib/supabase/server";
import { recordDuplicateSuggestions, resolveLeadIdentity, normalizeEmail, normalizePhone } from "@/lib/leads/dedup";
import { chatLeadKey } from "@/lib/leads/server-keys";
import { splitDestinationItem } from "@/lib/leads/destination-normalize";
import { resolveLeadByPhone } from "./process-inbound";
import { buildLeadFromConversation } from "./lead-from-conversation";
import { conversationContactCountry } from "./website-chat/auto-lead";
import { createChatLead } from "./website-chat/auto-lead-db";

type Db = Awaited<ReturnType<typeof createServiceClient>>;

export interface ConvertibleConversation {
  id: string;
  lead_id: string | null;
  provider: string;
  contact_display_name: string | null;
  contact_phone: string | null;
  meta: { contact_email?: unknown; contact_country?: unknown } | null;
}

export type ConvertResult = "created" | "matched" | "relinked" | "already_linked";

interface LeadState {
  id: string;
  deleted_at: string | null;
  merged_into: string | null;
}

export async function convertConversation(
  db: Db,
  a: { tenantId: string; industryId: string | null; actorId: string; conv: ConvertibleConversation },
): Promise<{ result: ConvertResult; leadId: string } | null> {
  const { tenantId, conv } = a;
  let deadId: string | null = null;

  const readLead = async (id: string) => {
    const { data, error } = await db.from("leads").select("id, deleted_at, merged_into").eq("id", id).eq("tenant_id", tenantId).maybeSingle();
    if (error) throw new Error(`Could not read the lead: ${error.message}`); // never treat "unknown" as "deleted"
    return data as LeadState | null;
  };

  // Fills an empty link, or replaces the same dead one, so two clicks can't undo each other.
  const link = async (leadId: string, result: ConvertResult) => {
    const update = db.from("conversations").update({ lead_id: leadId }).eq("id", conv.id).eq("tenant_id", tenantId);
    const { data, error } = await (deadId ? update.eq("lead_id", deadId) : update.is("lead_id", null)).select("id").maybeSingle();
    if (error) throw new Error(`Could not link the chat: ${error.message}`);
    if (data) return { result, leadId };
    const { data: now } = await db.from("conversations").select("lead_id").eq("id", conv.id).eq("tenant_id", tenantId).maybeSingle();
    const current = (now as { lead_id: string | null } | null)?.lead_id;
    return current ? { result: "already_linked" as const, leadId: current } : null;
  };

  if (conv.lead_id) {
    let lead = await readLead(conv.lead_id);
    if (lead && !lead.deleted_at) return { result: "already_linked", leadId: lead.id };
    deadId = conv.lead_id;
    const seen = new Set<string>();
    while (lead?.merged_into && !seen.has(lead.merged_into)) {
      seen.add(lead.merged_into);
      lead = await readLead(lead.merged_into);
      if (lead && !lead.deleted_at) return link(lead.id, "relinked");
    }
  }

  const fields = buildLeadFromConversation(conv);
  const byPhone = await resolveLeadByPhone(db, tenantId, fields.phone ?? null);
  const identity = await resolveLeadIdentity(db, {
    tenantId,
    normalizedEmail: normalizeEmail(fields.email ?? null),
    normalizedPhone: normalizePhone(fields.phone ?? null),
  });
  const match = byPhone ?? (identity.match === "email" ? (identity.existingLead?.id ?? null) : null);
  if (match) return link(match, deadId ? "relinked" : "matched");

  const countries = splitDestinationItem(conversationContactCountry(conv.meta) ?? "");
  let keyLeadId: string | null = null;
  // Each turn is one more deleted lead holding the chat's key.
  for (let i = 0; i < 20; i++) {
    const key: string = chatLeadKey(conv.provider, conv.id, keyLeadId ?? undefined);
    const made = await createChatLead(db, {
      tenantId,
      conversationId: conv.id,
      provider: conv.provider,
      key,
      fields: { ...fields, countries },
      tags: a.industryId === "education_consultancy" ? ["student"] : [],
      actorId: a.actorId,
    });
    if (!made) return null;
    if ("id" in made) {
      if (made.created && identity.phoneMatchLeadIds.length > 0) {
        await recordDuplicateSuggestions(db, { tenantId, leadId: made.id, suggestedLeadIds: identity.phoneMatchLeadIds, reason: "phone" });
      }
      return link(made.id, made.created ? "created" : deadId ? "relinked" : "matched");
    }
    // A deleted lead holds the key: make a new one from the dead lead the chat points to now, else from the key's holder.
    const { data: holder } = await db.from("leads").select("id").eq("tenant_id", tenantId).eq("idempotency_key", key).maybeSingle();
    if (!holder) return null;
    keyLeadId = keyLeadId === null && deadId ? deadId : (holder as { id: string }).id;
  }
  return null;
}
