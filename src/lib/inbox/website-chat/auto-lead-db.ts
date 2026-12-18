// EDGEX-280: the database half of the website-chat auto lead (see auto-lead.ts for the rule). Every query is scoped by tenant_id.
import type { createServiceClient } from "@/lib/supabase/server";
import { logger } from "@/lib/logger";
import { resolveLeadPipelineAndStage } from "@/lib/leads/pipeline-resolution";
import { canonicalizeDestinationsForTenant } from "@/lib/leads/destination-catalog";
import { enterIntakeStage, runNewLeadSideEffects } from "@/lib/leads/new-lead-side-effects";
import type { AutoLeadDeps } from "./auto-lead";

type Db = Awaited<ReturnType<typeof createServiceClient>>;

export function websiteChatLeadDeps(db: Db, tenantId: string, conversationId: string, findExistingLead: () => Promise<string | null>): AutoLeadDeps {
  return {
    findExistingLead,
    createLead: async (fields) => {
      const key = `webchat-${conversationId}`; // one lead per chat, even when two events arrive together
      const resolved = await resolveLeadPipelineAndStage(db, { tenantId, log: logger });
      if (!resolved.ok) {
        logger.warn({ conversationId, reason: resolved.reason }, "Website chat lead not created: no pipeline or stage");
        return null;
      }
      // Lands exactly like a form submission: the tenant's intake list ("New Leads") and its default branch.
      const [{ data: intake }, { data: branch }] = await Promise.all([
        db.from("lead_lists").select("id").eq("tenant_id", tenantId).eq("is_intake", true).limit(1).maybeSingle(),
        db.from("branches").select("id").eq("tenant_id", tenantId).eq("is_default", true).limit(1).maybeSingle(),
      ]);
      const destinations = await canonicalizeDestinationsForTenant(db, tenantId, fields.countries);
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
          phone: fields.phone ?? null,
          destinations,
          intake_source: fields.intake_source ?? null,
          intake_medium: fields.intake_medium ?? null,
          tags: ["student"],
          idempotency_key: key,
          branch_id: (branch as { id: string } | null)?.id ?? null,
          ...(intake ? { list_id: (intake as { id: string }).id } : {}),
        })
        .select("id")
        .single();
      if (!error && lead) {
        const leadId = (lead as { id: string }).id;
        // Only a lead made here (not one found by the idempotency key below, not an existing one linked) gets the form-lead side effects.
        try {
          const listId = (intake as { id: string } | null)?.id ?? null;
          const { data: tenant } = await db.from("tenants").select("industry_id").eq("id", tenantId).maybeSingle();
          await enterIntakeStage(db, { tenantId, industryId: (tenant as { industry_id?: string | null } | null)?.industry_id, leadId, listId, log: logger });
          runNewLeadSideEffects(db, {
            tenantId,
            leadId,
            assignedTo: null,
            firstName: fields.first_name,
            lastName: fields.last_name ?? null,
            email: fields.email ?? null,
            phone: fields.phone ?? null,
            stageId: resolved.stageId,
            listId,
            source: "Website / Chat",
            intakeSource: fields.intake_source ?? null,
            intakeMedium: fields.intake_medium ?? null,
            audit: { changes: { source: { old: null, new: "website_chat" } } },
            eventPayload: { source: "website_chat", conversation_id: conversationId },
            log: logger,
          });
        } catch (err) {
          logger.warn({ conversationId, err: err instanceof Error ? err.message : String(err) }, "Website chat lead side effects failed (non-fatal)");
        }
        return leadId;
      }
      if (error?.code === "23505") {
        const { data: existing } = await db.from("leads").select("id").eq("tenant_id", tenantId).eq("idempotency_key", key).is("deleted_at", null).maybeSingle();
        if (existing) return (existing as { id: string }).id;
      }
      logger.warn({ conversationId, code: error?.code }, "Website chat lead not created");
      return null;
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
