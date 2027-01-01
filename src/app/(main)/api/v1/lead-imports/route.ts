import { NextRequest } from "next/server";
import { apiSuccess, apiServiceUnavailable, apiValidationError } from "@/lib/api/response";
import { createRequestLogger } from "@/lib/logger";
import { STARTED_STATUSES } from "@/industries/education-consultancy/features/lead-import/lib/history";
import { requireImportAccess } from "@/industries/education-consultancy/features/lead-import/server/guard";

// GET /api/v1/lead-imports?kind=lead — the newest 5 imports that were started, for every owner and admin of the account.
export async function GET(request: NextRequest) {
  const guard = await requireImportAccess();
  if (!guard.ok) return guard.response;
  const kind = request.nextUrl.searchParams.get("kind");
  if (kind !== "lead" && kind !== "contact") return apiValidationError({ kind: ["kind must be lead or contact"] });

  const { data, error } = await guard.db
    .from("lead_imports")
    .select("id, file_name, status, added_count, created_at, rows_deleted_at")
    .eq("kind", kind)
    .in("status", [...STARTED_STATUSES])
    .order("created_at", { ascending: false })
    .limit(5);
  return error ? apiServiceUnavailable("Couldn't load the last imports.") : apiSuccess(data);
}

// POST /api/v1/lead-imports — starts an import as a draft; its rows follow in chunks.
export async function POST(request: NextRequest) {
  const guard = await requireImportAccess();
  if (!guard.ok) return guard.response;
  const { auth, db } = guard;

  const body = ((await request.json().catch(() => null)) ?? {}) as { kind?: unknown; file_name?: unknown };
  if (body.kind !== "lead" && body.kind !== "contact") return apiValidationError({ kind: ["kind must be lead or contact"] });
  const fileName = typeof body.file_name === "string" ? body.file_name.trim().slice(0, 255) : "";
  if (!fileName) return apiValidationError({ file_name: ["file_name is required"] });

  const { data, error } = await db.from("lead_imports").insert({ kind: body.kind, file_name: fileName, created_by: auth.userId }).select("id, kind, status").single();
  if (error) {
    createRequestLogger({ requestId: crypto.randomUUID(), method: "POST", path: "/api/v1/lead-imports" }).error({ err: error }, "Failed to start an import");
    return apiServiceUnavailable("Couldn't start the import. Try again.");
  }
  return apiSuccess(data, 201);
}
