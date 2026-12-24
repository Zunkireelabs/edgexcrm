// What must happen after a NEW lead is inserted by an intake path (public form, website chat): the same smart assignment, audit,
// event, admin notification, email-forward rules and new-lead email for every path. Extracted from the public submit route (EDGEX-280).
// Every step is fire-and-forget and logged: nothing here may block or fail the caller.
import type { createServiceClient } from "@/lib/supabase/server";
import { createAuditLog, emitEvent } from "@/lib/api/audit";
import { upsertThreadNotification, getTenantAdminRecipients, NotificationTypes } from "@/lib/notifications";
import { processEmailForwardRules } from "@/lib/email/email-forward";
import { dispatchNotificationEmail, newLeadEvent } from "@/lib/email/notify";
import { assignDisplayIds } from "@/lib/leads/assign-display-ids";
import { requestSmartAssignment } from "@/industries/education-consultancy/features/home/server/assignment/request";
import { onLeadsEnteredStageSafe } from "@/industries/_shared/features/outreach/lib/stage-auto-enroll";
import type { Lead } from "@/types/database";

type Db = Awaited<ReturnType<typeof createServiceClient>>;
type Log = { error: (obj: unknown, msg?: string) => void };

/** A lead created straight into an intake list: start that list's outreach and give education leads their display id. */
export async function enterIntakeStage(
  db: Db,
  a: { tenantId: string; industryId: string | null | undefined; leadId: string; listId: string | null; log: Log }
): Promise<void> {
  if (a.listId) await onLeadsEnteredStageSafe({ tenantId: a.tenantId, leadIds: [a.leadId], fromListId: null, toListId: a.listId });
  if (a.industryId === "education_consultancy") {
    void assignDisplayIds({ supabase: db, tenantId: a.tenantId, industryId: a.industryId, destinationListId: a.listId, leadIds: [a.leadId] }).catch((err) =>
      a.log.error({ err }, "assignDisplayIds on create failed")
    );
  }
}

export interface NewLeadSideEffects {
  tenantId: string;
  leadId: string;
  assignedTo: string | null;
  /** Who created it, for the audit entry; null or absent = the system. */
  actorId?: string | null;
  firstName: string | null;
  lastName: string | null;
  email: string | null;
  phone: string | null;
  stageId: string;
  listId: string | null;
  /** Human-readable source in the email: the form name, "Website / Chat"… */
  source: string;
  intakeSource?: string | null;
  intakeMedium?: string | null;
  intakeCampaign?: string | null;
  answers?: { label: string; value: string }[];
  /** Audit + event payloads differ per path. */
  audit: { changes: Record<string, { old: unknown; new: unknown }>; skip?: boolean; ipAddress?: string | null; userAgent?: string | null };
  eventPayload: Record<string, unknown>;
  requestId?: string;
  log: Log;
}

export function runNewLeadSideEffects(db: Db, s: NewLeadSideEffects): void {
  const { tenantId, leadId, log } = s;
  void requestSmartAssignment({ tenantId, leadId, assignedTo: s.assignedTo });

  void Promise.all([
    s.audit.skip
      ? Promise.resolve()
      : createAuditLog({
          tenantId,
          userId: s.actorId ?? null,
          action: "lead.created",
          entityType: "lead",
          entityId: leadId,
          changes: s.audit.changes,
          ipAddress: s.audit.ipAddress,
          userAgent: s.audit.userAgent,
          requestId: s.requestId,
        }),
    emitEvent({ tenantId, type: "lead.created", entityType: "lead", entityId: leadId, payload: s.eventPayload, requestId: s.requestId }),
    (async () => {
      try {
        const leadName = `${s.firstName || ""} ${s.lastName || ""}`.trim() || "A lead";
        const adminIds = await getTenantAdminRecipients(db, tenantId);
        await Promise.all(
          adminIds.map((userId) =>
            upsertThreadNotification({ tenantId, userId, type: NotificationTypes.LEAD_CREATED, title: "New lead", message: leadName, link: `/leads/${leadId}` })
          )
        );
      } catch (err) {
        log.error({ err }, "Failed to create lead.created notification");
      }
    })(),
  ]).catch((err) => log.error({ err }, "lead.created side effects failed"));

  void processEmailForwardRules({
    tenantId,
    lead: { id: leadId, first_name: s.firstName, last_name: s.lastName, email: s.email, phone: s.phone } as Lead,
    newStageId: s.stageId,
  }).catch((err) => log.error({ err }, "Email rule on create failed"));

  // Only brand-new inserts reach here; a lead routed to another list is skipped inside the event, the ledger makes a repeat harmless.
  void dispatchNotificationEmail(newLeadEvent, {
    tenantId,
    leadId,
    firstName: s.firstName,
    lastName: s.lastName,
    email: s.email,
    phone: s.phone,
    source: s.source,
    intakeSource: s.intakeSource,
    intakeMedium: s.intakeMedium,
    intakeCampaign: s.intakeCampaign,
    answers: s.answers ?? [],
    listId: s.listId,
    isFinal: true,
  }).catch(() => {});
}
