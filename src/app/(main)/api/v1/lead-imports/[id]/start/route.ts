import { NextRequest, after } from "next/server";
import { apiSuccess, apiNotFound, apiConflict, apiServiceUnavailable, apiValidationError } from "@/lib/api/response";
import { isUUID } from "@/lib/api/validation";
import { createRequestLogger } from "@/lib/logger";
import { requireImportAccess } from "@/industries/education-consultancy/features/lead-import/server/guard";
import { resolveChoices } from "@/industries/education-consultancy/features/lead-import/server/choices";
import { processLeadImport } from "@/industries/education-consultancy/features/lead-import/server/runner";
import { MAX_IMPORT_ROWS } from "@/industries/education-consultancy/features/lead-import/lib/fields";

// POST /api/v1/lead-imports/[id]/start { list_id, branch_id, assigned_to, source, include: [row ids] }
// `include` = the "maybe the same person" rows the admin ticked to add anyway.
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireImportAccess();
  if (!guard.ok) return guard.response;
  const { auth, db } = guard;
  const { id } = await params;
  if (isUUID()(id)) return apiNotFound("Import");
  const log = createRequestLogger({ requestId: crypto.randomUUID(), method: "POST", path: "/api/v1/lead-imports/[id]/start" });
  const failed = apiServiceUnavailable("Couldn't start the import. Try again.");

  const body = ((await request.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const include = Array.isArray(body.include) ? body.include : [];
  if (include.length > MAX_IMPORT_ROWS || include.some((v) => typeof v !== "string" || isUUID()(v))) {
    return apiValidationError({ include: ["include must be a list of row ids"] });
  }

  const { data, error: readError } = await db.from("lead_imports").select("kind, status").eq("id", id).maybeSingle();
  if (readError) return failed;
  const found = data as unknown as { kind: "lead" | "contact"; status: string } | null;
  if (!found) return apiNotFound("Import");
  if (found.status !== "ready") return apiConflict("This import cannot be started.");

  try {
    const resolved = await resolveChoices(auth, found.kind, body);
    if (!resolved.ok) return apiValidationError(resolved.errors);

    const tick = async (value: boolean, ids?: string[]) => {
      const q = db.from("lead_import_rows").update({ include: value }).eq("import_id", id);
      const { error } = await (ids ? q.in("id", ids) : q.eq("include", true));
      if (error) throw error;
    };
    await tick(false);
    for (let i = 0; i < include.length; i += 200) await tick(true, include.slice(i, i + 200) as string[]);

    const { data: queued, error } = await db
      .from("lead_imports")
      .update({ status: "queued", choices: resolved.choices })
      .eq("id", id)
      .eq("status", "ready")
      .select("id");
    if (error) throw error;
    if (!queued?.length) return apiConflict("This import has already started.");
  } catch (err) {
    log.error({ err, importId: id }, "Failed to start the import");
    return failed;
  }

  after(() => processLeadImport(auth.tenantId, id));
  return apiSuccess({ id, status: "queued" });
}
