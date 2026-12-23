// EDGEX-280: the database half of the website-chat auto lead (see auto-lead.ts for the rule). Every query is scoped by tenant_id.
import type { createServiceClient } from "@/lib/supabase/server";
import { logger } from "@/lib/logger";
import { chatLeadKey } from "@/lib/leads/server-keys";
import { resolveLeadPipelineAndStage } from "@/lib/leads/pipeline-resolution";
import { canonicalizeDestinationsForTenant } from "@/lib/leads/destination-catalog";
import { enterIntakeStage, runNewLeadSideEffects } from "@/lib/leads/new-lead-side-effects";
import { syncOriginMembership } from "@/lib/leads/branch-membership";
import { normalizeEmail, resolveLeadIdentity } from "@/lib/leads/dedup";
import { normalizePhoneForStorage } from "@/lib/phone-utils";
import type { AutoLeadDeps } from "./auto-lead";

type Db = Awaited<ReturnType<typeof createServiceClient>>;

const SOURCES: Record<string, { label: string; code: string }> = {
  chatwoot: { label: "Website / Chat", code: "website_chat" },
  whatsapp: { label: "WhatsApp / Chat", code: "whatsapp_chat" },
};

export interface ChatLead {
  tenantId: string;
  conversationId: string;
  provider: string;
  /** The creation key (chatLeadKey): one lead per chat, even when two requests arrive together. */
  key: string;
  fields: Parameters<AutoLeadDeps["createLead"]>[0];
  tags: string[];
  /** The staff member who pressed Convert; null = the system. */
  actorId: string | null;
}

/** `conflict`: the insert clashed and no live lead was found for it. null: nothing could be created. */
export async function createChatLead(db: Db, c: ChatLead): Promise<{ id: string; created: boolean } | { conflict: true } | null> {
  const { tenantId, conversationId, fields, key } = c;
  const source = SOURCES[c.provider] ?? { label: "Inbox / Chat", code: "inbox_chat" };
  const resolved = await resolveLeadPipelineAndStage(db, { tenantId, log: logger });
  if (!resolved.ok) {
    logger.warn({ conversationId, reason: resolved.reason }, "Chat lead not created: no pipeline or stage");
    return null;
  }
  // Lands exactly like a form submission: the tenant's intake list ("New Leads") and its default branch.
  const [{ data: intake }, { data: branch }] = await Promise.all([
    db.from("lead_lists").select("id").eq("tenant_id", tenantId).eq("is_intake", true).limit(1).maybeSingle(),
    db.from("branches").select("id").eq("tenant_id", tenantId).eq("is_default", true).limit(1).maybeSingle(),
  ]);
  const destinations = await canonicalizeDestinationsForTenant(db, tenantId, fields.countries);
  const branchId = (branch as { id: string } | null)?.id ?? null;
  const phone = normalizePhoneForStorage(fields.phone ?? null);
  const { data: lead, error } = await db
    .from("leads")
    .insert({
      tenant_id: tenantId,
      pipeline_id: resolved.pipelineId,
      stage_id: resolved.stageId,
      status: resolved.statusSlug,
      is_final: true,
      step: 1,
      first_name: fields.first_name,
      last_name: fields.last_name,
      email: fields.email ?? null,
      phone,
      destinations,
      intake_source: fields.intake_source ?? null,
      intake_medium: fields.intake_medium ?? null,
      tags: c.tags,
      idempotency_key: key,
      branch_id: branchId,
      ...(intake ? { list_id: (intake as { id: string }).id } : {}),
    })
    .select("id")
    .single();
  if (!error && lead) {
    const leadId = (lead as { id: string }).id;
    try {
      await syncOriginMembership(db, tenantId, leadId, branchId, null);
    } catch (err) {
      logger.warn({ conversationId, err: err instanceof Error ? err.message : String(err) }, "Chat lead branch membership failed (non-fatal)");
    }
    // Only a lead made here (not one found below, not an existing one linked) gets the form-lead side effects.
    try {
      const listId = (intake as { id: string } | null)?.id ?? null;
      const { data: tenant } = await db.from("tenants").select("industry_id").eq("id", tenantId).maybeSingle();
      await enterIntakeStage(db, { tenantId, industryId: (tenant as { industry_id?: string | null } | null)?.industry_id, leadId, listId, log: logger });
      runNewLeadSideEffects(db, {
        tenantId,
        leadId,
        assignedTo: null,
        actorId: c.actorId,
        firstName: fields.first_name,
        lastName: fields.last_name ?? null,
        email: fields.email ?? null,
        phone,
        stageId: resolved.stageId,
        listId,
        source: source.label,
        intakeSource: fields.intake_source ?? null,
        intakeMedium: fields.intake_medium ?? null,
        audit: { changes: { source: { old: null, new: source.code } } },
        eventPayload: { source: source.code, conversation_id: conversationId },
        log: logger,
      });
    } catch (err) {
      logger.warn({ conversationId, err: err instanceof Error ? err.message : String(err) }, "Chat lead side effects failed (non-fatal)");
    }
    return { id: leadId, created: true };
  }
  if (error?.code === "23505") {
    // Our key first, then the oldest lead with this email (the unique email index, migration 033).
    const { data: existing } = await db.from("leads").select("id").eq("tenant_id", tenantId).eq("idempotency_key", key).is("deleted_at", null).maybeSingle();
    if (existing) return { id: (existing as { id: string }).id, created: false };
    const identity = await resolveLeadIdentity(db, { tenantId, normalizedEmail: normalizeEmail(fields.email ?? null), normalizedPhone: null });
    if (identity.existingLead) return { id: identity.existingLead.id, created: false };
    return { conflict: true };
  }
  logger.warn({ conversationId, code: error?.code }, "Chat lead not created");
  return null;
}

export function websiteChatLeadDeps(db: Db, tenantId: string, conversationId: string, findExistingLead: () => Promise<string | null>): AutoLeadDeps {
  return {
    findExistingLead,
    createLead: async (fields) => {
      const made = await createChatLead(db, {
        tenantId,
        conversationId,
        provider: "chatwoot",
        key: chatLeadKey("chatwoot", conversationId),
        fields,
        tags: ["student"],
        actorId: null,
      });
      return made && "id" in made ? made.id : null;
    },
    linkConversation: async (leadId) => {
      const { data } = await db
        .from("conversations")
        .update({ lead_id: leadId })
        .eq("id", conversationId)
        .eq("tenant_id", tenantId)
        .is("lead_id", null)
        .select("id")
        .maybeSingle();
      return Boolean(data);
    },
  };
}
