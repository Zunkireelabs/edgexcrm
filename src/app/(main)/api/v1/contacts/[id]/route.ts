import { hiddenValueErrors } from "@/lib/inbox/hidden-values";
import { NextRequest } from "next/server";
import { authenticateRequest, requireAdmin } from "@/lib/api/auth";
import {
  apiSuccess,
  apiUnauthorized,
  apiForbidden,
  apiNotFound,
  apiError,
  apiValidationError,
} from "@/lib/api/response";
import { validate, maxLength, optionalMaxLength, isUUID, isIn } from "@/lib/api/validation";
import { createRequestLogger } from "@/lib/logger";
import { scopedClient } from "@/lib/supabase/scoped";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { createAuditLog, emitEvent } from "@/lib/api/audit";

interface Props {
  params: Promise<{ id: string }>;
}

export async function GET(_request: NextRequest, { params }: Props) {
  const { id } = await params;
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!getFeatureAccess(auth.industryId, FEATURES.CRM_CONTACTS)) return apiForbidden();

  const db = await scopedClient(auth);
  const { data: contact, error } = await db
    .from("contacts")
    .select("*, accounts!contacts_account_id_fkey(id, name, owner_id, primary_contact_id), project_contacts(role, projects(id, name, account_id, accounts!projects_account_id_fkey(id, name)))")
    .eq("id", id)
    .is("deleted_at", null)
    .maybeSingle();

  if (error) return apiError("DB_ERROR", "Failed to fetch contact", 500);
  if (!contact) return apiNotFound("Contact");

  const contactRow = contact as unknown as {
    account_id: string | null;
    accounts: { owner_id: string | null } | null;
  };

  const [sourceLead, accountSiblings, accountOwnerEmail] = await Promise.all([
    db
      .from("leads")
      .select("id, first_name, last_name, created_at")
      .eq("converted_contact_id", id)
      .is("deleted_at", null)
      .limit(1)
      .maybeSingle()
      .then(({ data }) => data ?? null),
    contactRow.account_id
      ? db
          .from("contacts")
          .select("id, first_name, last_name, title")
          .eq("account_id", contactRow.account_id)
          .neq("id", id)
          .is("deleted_at", null)
          .order("first_name", { ascending: true })
          .limit(11)
          .then(({ data }) => data ?? [])
      : Promise.resolve([]),
    contactRow.accounts?.owner_id
      ? db
          .raw()
          .auth.admin.getUserById(contactRow.accounts.owner_id)
          .then(({ data }) => data?.user?.email ?? null)
          .catch(() => null)
      : Promise.resolve(null),
  ]);

  const contactData = contact as unknown as Record<string, unknown>;
  return apiSuccess({
    ...contactData,
    source_lead: sourceLead,
    account_siblings: accountSiblings,
    account_owner_email: accountOwnerEmail,
  });
}

export async function PATCH(request: NextRequest, { params }: Props) {
  const { id } = await params;
  const requestId = crypto.randomUUID();
  const log = createRequestLogger({ requestId, method: "PATCH", path: `/api/v1/contacts/${id}` });

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!getFeatureAccess(auth.industryId, FEATURES.CRM_CONTACTS)) return apiForbidden();
  if (!requireAdmin(auth)) return apiForbidden();

  let body: Record<string, unknown>;
  try {
    body = await request.json();
  } catch {
    return apiError("INVALID_JSON", "Request body must be valid JSON", 400);
  }

  if (body.account_id !== undefined) {
    return apiError("VALIDATION_ERROR", "account_id cannot be changed in v1", 400);
  }

  const validationRules: Record<string, ReturnType<typeof maxLength>[]> = {
    first_name: [maxLength(255)],
    last_name: [maxLength(255)],
    email: [optionalMaxLength(255)],
    phone: [optionalMaxLength(50)],
    title: [optionalMaxLength(255)],
    notes: [optionalMaxLength(2000)],
  };
  if (body.status !== undefined) {
    (validationRules as Record<string, unknown[]>).status = [isIn(["active", "inactive"])];
  }
  if (body.assigned_to !== undefined && body.assigned_to !== null) {
    (validationRules as Record<string, unknown[]>).assigned_to = [isUUID()];
  }

  const { valid, errors } = validate(body, validationRules);
  if (!valid) return apiValidationError(errors);

  const db = await scopedClient(auth);

  const { data: existing } = await db
    .from("contacts")
    .select("id, email, phone")
    .eq("id", id)
    .is("deleted_at", null)
    .maybeSingle();
  if (!existing) return apiNotFound("Contact");

  const patch: Record<string, unknown> = {};
  const hidden = hiddenValueErrors(body, ["phone", "email"]); // EDGEX-307
  if (hidden) return apiValidationError(hidden);
  if (body.first_name !== undefined) patch.first_name = String(body.first_name).trim();
  if (body.last_name !== undefined) patch.last_name = String(body.last_name).trim();
  if (body.email !== undefined) patch.email = body.email ? String(body.email).trim() : null;
  if (body.phone !== undefined) patch.phone = body.phone ? String(body.phone).trim() : null;
  if (body.title !== undefined) patch.title = body.title ? String(body.title).trim() : null;
  if (body.status !== undefined) patch.status = body.status;
  if (body.assigned_to !== undefined) patch.assigned_to = body.assigned_to ?? null;
  if (body.notes !== undefined) patch.notes = body.notes ? String(body.notes).trim() : null;

  // Enforce the same "at least one of email or phone" invariant as POST.
  // Without this a PATCH could clear both fields, leaving a contact with no
  // way to reach them.
  const existingRow = existing as unknown as { id: string; email: string | null; phone: string | null };
  const resultingEmail = (patch.email !== undefined ? patch.email : existingRow.email) as string | null;
  const resultingPhone = (patch.phone !== undefined ? patch.phone : existingRow.phone) as string | null;
  if (!resultingEmail && !resultingPhone) {
    return apiError("VALIDATION_ERROR", "At least one of email or phone is required", 400);
  }

  const { data: updated, error } = await db
    .from("contacts")
    .update(patch)
    .eq("id", id)
    .select("*, accounts!contacts_account_id_fkey(id, name)")
    .single();

  if (error) {
    log.error({ error }, "Failed to update contact");
    return apiError("DB_ERROR", "Failed to update contact", 500);
  }

  await createAuditLog({
    tenantId: auth.tenantId,
    userId: auth.userId,
    action: "contact.updated",
    entityType: "contact",
    entityId: id,
    changes: { patch: { old: existing, new: patch } },
    requestId,
  });

  log.info({ contactId: id }, "Contact updated");
  return apiSuccess(updated);
}

export async function DELETE(_request: NextRequest, { params }: Props) {
  const { id } = await params;
  const requestId = crypto.randomUUID();
  const log = createRequestLogger({ requestId, method: "DELETE", path: `/api/v1/contacts/${id}` });

  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!getFeatureAccess(auth.industryId, FEATURES.CRM_CONTACTS)) return apiForbidden();
  if (!requireAdmin(auth)) return apiForbidden();

  const db = await scopedClient(auth);

  const { data: existing } = await db
    .from("contacts")
    .select("id")
    .eq("id", id)
    .is("deleted_at", null)
    .maybeSingle();
  if (!existing) return apiNotFound("Contact");

  const { error: softDeleteError } = await db
    .from("contacts")
    .update({ deleted_at: new Date().toISOString() })
    .eq("id", id);

  if (softDeleteError) {
    log.error({ error: softDeleteError }, "Failed to soft-delete contact");
    return apiError("DB_ERROR", "Failed to delete contact", 500);
  }

  // Clear dangling primary_contact_id references on accounts
  await db
    .from("accounts")
    .update({ primary_contact_id: null })
    .eq("primary_contact_id", id);

  await Promise.all([
    createAuditLog({
      tenantId: auth.tenantId,
      userId: auth.userId,
      action: "contact.deleted",
      entityType: "contact",
      entityId: id,
      requestId,
    }),
    emitEvent({
      tenantId: auth.tenantId,
      type: "contact.deleted",
      entityType: "contact",
      entityId: id,
      requestId,
    }),
  ]);

  log.info({ contactId: id }, "Contact soft-deleted");
  return apiSuccess({ id });
}
