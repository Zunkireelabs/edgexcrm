import { NextRequest, after } from "next/server";
import { apiSuccess, apiNotFound, apiConflict, apiServiceUnavailable } from "@/lib/api/response";
import { isUUID } from "@/lib/api/validation";
import { requireImportAccess } from "@/industries/education-consultancy/features/lead-import/server/guard";
import { processLeadImport } from "@/industries/education-consultancy/features/lead-import/server/runner";

// POST /api/v1/lead-imports/[id]/undo — moves this import's people to the recycle bin, except those someone worked on.
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireImportAccess();
  if (!guard.ok) return guard.response;
  const { auth, db } = guard;
  const { id } = await params;
  if (isUUID()(id)) return apiNotFound("Import");
  const failed = apiServiceUnavailable("Couldn't start Undo. Try again.");

  const { data, error: readError } = await db.from("lead_imports").select("status, choices, rows_deleted_at").eq("id", id).maybeSingle();
  if (readError) return failed;
  const found = data as unknown as { status: string; choices: Record<string, unknown>; rows_deleted_at: string | null } | null;
  if (!found) return apiNotFound("Import");
  if (found.rows_deleted_at) return apiConflict("Undo is only possible for 30 days after an import.");

  const { data: started, error } = await db
    .from("lead_imports")
    .update({ status: "undoing", error: null, choices: { ...found.choices, undo_by: auth.userId } })
    .eq("id", id)
    .in("status", ["completed", "failed"])
    .select("id");
  if (error) return failed;
  if (!started?.length) return apiConflict("There is nothing to undo.");

  after(() => processLeadImport(auth.tenantId, id));
  return apiSuccess({ id, status: "undoing" });
}
