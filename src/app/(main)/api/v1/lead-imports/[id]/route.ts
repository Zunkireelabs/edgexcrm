import { NextRequest } from "next/server";
import { apiSuccess, apiNotFound, apiServiceUnavailable } from "@/lib/api/response";
import { isUUID } from "@/lib/api/validation";
import { requireImportAccess } from "@/industries/education-consultancy/features/lead-import/server/guard";

// GET /api/v1/lead-imports/[id] — status and counts, polled while the import or its Undo runs.
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireImportAccess();
  if (!guard.ok) return guard.response;
  const { id } = await params;
  if (isUUID()(id)) return apiNotFound("Import");

  const { data, error } = await guard.db
    .from("lead_imports")
    .select(
      "id, kind, file_name, status, total_count, new_count, have_count, maybe_count, twice_count, bad_count, added_count, skipped_count, failed_count, undone_count, kept_count, error, rows_deleted_at, finished_at",
    )
    .eq("id", id)
    .maybeSingle();
  if (error) return apiServiceUnavailable("Couldn't load the import. Try again.");
  return data ? apiSuccess(data) : apiNotFound("Import");
}
