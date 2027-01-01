import { NextRequest } from "next/server";
import { apiSuccess, apiServiceUnavailable, apiValidationError } from "@/lib/api/response";
import { createRequestLogger } from "@/lib/logger";
import { requireImportAccess } from "@/industries/education-consultancy/features/lead-import/server/guard";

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
