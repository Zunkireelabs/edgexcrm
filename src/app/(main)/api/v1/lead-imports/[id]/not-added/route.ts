import { NextRequest } from "next/server";
import { apiNotFound, apiServiceUnavailable } from "@/lib/api/response";
import { isUUID } from "@/lib/api/validation";
import { requireImportAccess } from "@/industries/education-consultancy/features/lead-import/server/guard";
import { csvCell } from "@/industries/education-consultancy/features/lead-import/lib/csv";
import { FIELD_LABELS, IMPORT_FIELDS, type ImportValues } from "@/industries/education-consultancy/features/lead-import/lib/fields";

const PAGE = 1000;

// GET /api/v1/lead-imports/[id]/not-added — every row that was skipped or failed, with why, as a CSV that can be imported again.
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const guard = await requireImportAccess();
  if (!guard.ok) return guard.response;
  const { id } = await params;
  if (isUUID()(id)) return apiNotFound("Import");
  const failed = apiServiceUnavailable("Couldn't make the file. Try again.");

  const { data: found, error: readError } = await guard.db.from("lead_imports").select("id").eq("id", id).maybeSingle();
  if (readError) return failed;
  if (!found) return apiNotFound("Import");

  const lines = [["Row", ...IMPORT_FIELDS.map((f) => FIELD_LABELS[f]), "Why it was not added"].join(",")];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await guard.db
      .from("lead_import_rows")
      .select("row_number, mapped, problem, reason")
      .eq("import_id", id)
      .in("outcome", ["skipped", "failed"])
      .order("row_number", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) return failed;
    const rows = (data ?? []) as unknown as { row_number: number; mapped: ImportValues; problem: string | null; reason: string | null }[];
    for (const r of rows) {
      lines.push([String(r.row_number), ...IMPORT_FIELDS.map((f) => csvCell(r.mapped[f] ?? "")), csvCell(r.problem ?? r.reason ?? "")].join(","));
    }
    if (rows.length < PAGE) break;
  }

  // The BOM makes Excel read the file as UTF-8.
  return new Response(`\uFEFF${lines.join("\r\n")}\r\n`, {
    headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": 'attachment; filename="rows-not-added.csv"' },
  });
}
