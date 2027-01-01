import { NextRequest } from "next/server";
import { apiSuccess, apiNotFound, apiConflict, apiServiceUnavailable } from "@/lib/api/response";
import { isUUID } from "@/lib/api/validation";
import { createRequestLogger } from "@/lib/logger";
import { requireImportAccess } from "@/industries/education-consultancy/features/lead-import/server/guard";

// POST /api/v1/lead-imports/[id]/check — compares every row with the tenant's people, in the database, and returns the counts.
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireImportAccess();
  if (!guard.ok) return guard.response;
  const { db } = guard;
  const { id } = await params;
  if (isUUID()(id)) return apiNotFound("Import");

  const { data } = await db.from("lead_imports").select("status").eq("id", id).maybeSingle();
  const status = (data as unknown as { status: string } | null)?.status;
  if (!status) return apiNotFound("Import");
  if (status !== "draft" && status !== "ready") return apiConflict("This import has already started.");

  // scopedClient.rpc sets p_tenant_id only; this function's parameter is p_tenant.
  const { data: checked, error } = await db.raw().rpc("check_lead_import", { p_tenant: guard.auth.tenantId, p_import: id });
  if (error) {
    createRequestLogger({ requestId: crypto.randomUUID(), method: "POST", path: "/api/v1/lead-imports/[id]/check" }).error({ err: error, importId: id }, "Import check failed");
    return apiServiceUnavailable("Couldn't check the people. Try again.");
  }
  return apiSuccess(checked);
}
