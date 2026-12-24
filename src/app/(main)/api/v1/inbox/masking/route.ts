// GET   /api/v1/inbox/masking — is the Inbox masking phones and emails? (owner and admin)
// PATCH /api/v1/inbox/masking — { enabled: boolean } or { all_whatsapp: boolean } (EDGEX-308), OWNER ONLY. Its own route on purpose: admins can use
// tenant/settings and settings/organization, so this column must never be added to either.

import { NextRequest } from "next/server";
import { authenticateRequest, requireAdmin, type AuthContext } from "@/lib/api/auth";
import { apiUnauthorized, apiForbidden, apiSuccess, apiError, apiValidationError, apiInternalError } from "@/lib/api/response";
import { createAuditLog } from "@/lib/api/audit";
import { createServiceClient } from "@/lib/supabase/server";
import { resolveTenantTz } from "@/lib/filters/tenant-tz";
import { localDate } from "@/industries/education-consultancy/features/home/lib/time";
import { INDUSTRIES } from "@/industries/_registry";

// Only education's Home lists the call-backs that masking leaves unassigned.
const allowed = (auth: AuthContext) => auth.industryId === INDUSTRIES.EDUCATION_CONSULTANCY;

export async function GET() {
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!requireAdmin(auth)) return apiForbidden();

  const db = await createServiceClient();
  const [tenant, channels] = await Promise.all([
    db.from("tenants").select("inbox_mask_contacts, inbox_all_whatsapp").eq("id", auth.tenantId).single(),
    db.from("inbox_channels").select("display_name, meta").eq("tenant_id", auth.tenantId).eq("provider", "whatsapp").eq("status", "active"),
  ]);
  if (tenant.error || channels.error) return apiInternalError();

  return apiSuccess({
    enabled: (tenant.data as { inbox_mask_contacts: boolean }).inbox_mask_contacts,
    all_whatsapp: (tenant.data as { inbox_all_whatsapp: boolean }).inbox_all_whatsapp,
    can_change: auth.role === "owner",
    available: allowed(auth),
    channels_without_accept: ((channels.data ?? []) as { display_name: string; meta: { accept_required?: unknown } | null }[])
      .filter((c) => c.meta?.accept_required !== true)
      .map((c) => c.display_name),
  });
}

export async function PATCH(request: NextRequest) {
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (auth.role !== "owner") return apiForbidden("Only the owner can change this setting.");

  const body = (await request.json().catch(() => null)) as { enabled?: unknown; all_whatsapp?: unknown } | null;
  const { enabled, all_whatsapp: all } = body ?? {};
  if ((enabled === undefined) === (all === undefined)) return apiValidationError({ enabled: ["Send one of enabled or all_whatsapp"] });
  if (all !== undefined) {
    if (typeof all !== "boolean") return apiValidationError({ all_whatsapp: ["Must be true or false"] });
    return setAllWhatsapp(auth, all);
  }
  if (typeof enabled !== "boolean") return apiValidationError({ enabled: ["Must be true or false"] });
  if (enabled && !allowed(auth)) return apiForbidden("Masking isn't available for this account yet.");

  const db = await createServiceClient();
  const current = await db.from("tenants").select("inbox_mask_contacts, timezone").eq("id", auth.tenantId).single();
  if (current.error) return apiInternalError();
  const { inbox_mask_contacts: was, timezone } = current.data as { inbox_mask_contacts: boolean; timezone: string | null };
  if (was === enabled) return apiSuccess({ enabled });

  // Today's counselor reads were written from unmasked chat rows; each is made again when the person next opens Home.
  if (enabled) {
    const today = localDate(new Date(), resolveTenantTz(timezone));
    const { error } = await db.from("home_reads").delete().eq("tenant_id", auth.tenantId).eq("scope", "me").eq("for_date", today);
    if (error) return apiError("MASKING_NOT_TURNED_ON", "Masking wasn't turned on. Please try again.", 503);
  }

  const { error } = await db.from("tenants").update({ inbox_mask_contacts: enabled }).eq("id", auth.tenantId);
  if (error) return apiInternalError();

  await createAuditLog({
    tenantId: auth.tenantId,
    userId: auth.userId,
    action: "tenant.inbox_masking_changed",
    entityType: "tenant",
    entityId: auth.tenantId,
    changes: { inbox_mask_contacts: { old: was, new: enabled } },
  });
  return apiSuccess({ enabled });
}

/** Turning it off always works. On needs masking, or everyone would read students' phones and emails. */
async function setAllWhatsapp(auth: AuthContext, all: boolean) {
  if (all && !allowed(auth)) return apiForbidden("This setting isn't available for this account yet.");

  const db = await createServiceClient();
  const current = await db.from("tenants").select("inbox_mask_contacts, inbox_all_whatsapp").eq("id", auth.tenantId).single();
  if (current.error) return apiInternalError();
  const { inbox_mask_contacts: masking, inbox_all_whatsapp: was } = current.data as { inbox_mask_contacts: boolean; inbox_all_whatsapp: boolean };
  if (was === all) return apiSuccess({ all_whatsapp: all });
  if (all && !masking) return apiError("MASKING_OFF", "Hide contact details first.", 409);

  const { error } = await db.from("tenants").update({ inbox_all_whatsapp: all }).eq("id", auth.tenantId);
  if (error) return apiInternalError();

  await createAuditLog({
    tenantId: auth.tenantId,
    userId: auth.userId,
    action: "tenant.inbox_all_whatsapp_changed",
    entityType: "tenant",
    entityId: auth.tenantId,
    changes: { inbox_all_whatsapp: { old: was, new: all } },
  });
  return apiSuccess({ all_whatsapp: all });
}
