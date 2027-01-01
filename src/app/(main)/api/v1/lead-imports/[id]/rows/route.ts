import { NextRequest } from "next/server";
import { apiSuccess, apiNotFound, apiConflict, apiPaginated, apiServiceUnavailable, apiValidationError } from "@/lib/api/response";
import { isUUID } from "@/lib/api/validation";
import { createRequestLogger } from "@/lib/logger";
import { getTeamMembers } from "@/lib/supabase/queries";
import { requireImportAccess } from "@/industries/education-consultancy/features/lead-import/server/guard";
import { checkRow } from "@/industries/education-consultancy/features/lead-import/server/validate-row";
import { MAX_IMPORT_ROWS } from "@/industries/education-consultancy/features/lead-import/lib/fields";

const MAX_CHUNK = 1000;
const PAGE_SIZE = 50;
// Excel's last row. The file's row limit is enforced by counting what is saved.
const MAX_ROW_NUMBER = 1_048_576;
const RESULTS = ["new", "have", "maybe", "twice", "bad"];

interface RouteParams {
  params: Promise<{ id: string }>;
}

async function load(id: string) {
  const guard = await requireImportAccess();
  if (!guard.ok) return { response: guard.response };
  if (isUUID()(id)) return { response: apiNotFound("Import") };
  const { data, error } = await guard.db.from("lead_imports").select("id, status").eq("id", id).maybeSingle();
  if (error) return { response: apiServiceUnavailable("Couldn't load the import. Try again.") };
  const row = data as unknown as { id: string; status: string } | null;
  if (!row) return { response: apiNotFound("Import") };
  return { ...guard, status: row.status };
}

const log = (method: string) => createRequestLogger({ requestId: crypto.randomUUID(), method, path: "/api/v1/lead-imports/[id]/rows" });

// POST { rows: [{ row_number, values }] } — one chunk of the file. Sending a chunk again writes the same rows.
export async function POST(request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const found = await load(id);
  if (found.response) return found.response;
  if (found.status !== "draft") return apiConflict("This import has already been checked. Upload the file again.");

  const body = ((await request.json().catch(() => null)) ?? {}) as { rows?: unknown };
  const rows = Array.isArray(body.rows) ? (body.rows as { row_number?: unknown; values?: unknown }[]) : [];
  const valid = (r: { row_number?: unknown; values?: unknown }) =>
    // The header is row 1 or later.
    Number.isInteger(r?.row_number) && (r.row_number as number) >= 2 && (r.row_number as number) <= MAX_ROW_NUMBER && typeof r.values === "object" && !!r.values;
  if (!rows.length || rows.length > MAX_CHUNK || !rows.every(valid)) return apiValidationError({ rows: [`send 1 to ${MAX_CHUNK} rows`] });

  // Rows of this chunk that are already saved do not count twice.
  const { count, error: countError } = await found.db
    .from("lead_import_rows")
    .select("id", { count: "exact", head: true })
    .eq("import_id", id)
    .not("row_number", "in", `(${rows.map((r) => r.row_number as number).join(",")})`);
  if (countError) {
    log("POST").error({ err: countError, importId: id }, "Failed to count import rows");
    return apiServiceUnavailable("Couldn't save the rows. Try again.");
  }
  if ((count ?? 0) + rows.length > MAX_IMPORT_ROWS) {
    return apiValidationError({ rows: [`an import can hold ${MAX_IMPORT_ROWS} rows at most`] });
  }

  const checked = rows.map((r) => {
    const { problem, ...row } = checkRow(r.values as Record<string, unknown>);
    return { ...row, import_id: id, row_number: r.row_number as number, problem, check_result: problem ? "bad" : null };
  });
  const { error } = await found.db.from("lead_import_rows").upsert(checked, { onConflict: "tenant_id,import_id,row_number" });
  if (error) {
    log("POST").error({ err: error, importId: id }, "Failed to save import rows");
    return apiServiceUnavailable("Couldn't save the rows. Try again.");
  }
  return apiSuccess({ saved: checked.length });
}

interface Row {
  id: string;
  row_number: number;
  mapped: Record<string, string>;
  check_result: string;
  problem: string | null;
  matched_lead_id: string | null;
  twice_of_row: number | null;
  include: boolean;
}

// GET ?result=have&page=1 — one page of the check, with the person each row matched.
export async function GET(request: NextRequest, { params }: RouteParams) {
  const { id } = await params;
  const found = await load(id);
  if (found.response) return found.response;

  const search = request.nextUrl.searchParams;
  const result = search.get("result") ?? "new";
  if (!RESULTS.includes(result)) return apiValidationError({ result: ["unknown result"] });
  const page = Math.max(1, Math.trunc(Number(search.get("page"))) || 1);

  const { data, count, error } = await found.db
    .from("lead_import_rows")
    .select("id, row_number, mapped, check_result, problem, matched_lead_id, twice_of_row, include", { count: "exact" })
    .eq("import_id", id)
    .eq("check_result", result)
    .order("row_number", { ascending: true })
    .range((page - 1) * PAGE_SIZE, page * PAGE_SIZE - 1);
  if (error) {
    log("GET").error({ err: error, importId: id }, "Failed to read import rows");
    return apiServiceUnavailable("Couldn't load the rows. Try again.");
  }
  const rows = (data ?? []) as unknown as Row[];

  const ids = rows.map((r) => r.matched_lead_id).filter(Boolean) as string[];
  const people = new Map<string, Record<string, unknown>>();
  if (ids.length) {
    const [{ data: leads, error: leadsError }, { data: lists, error: listsError }, members] = await Promise.all([
      found.db.from("leads").select("id, first_name, last_name, assigned_to, list_id, tags").in("id", ids),
      found.db.from("lead_lists").select("id, name"),
      getTeamMembers(found.auth.tenantId),
    ]);
    if (leadsError || listsError) {
      log("GET").error({ err: leadsError ?? listsError, importId: id }, "Failed to read the matched people");
      return apiServiceUnavailable("Couldn't load the rows. Try again.");
    }
    const stage = new Map(((lists ?? []) as unknown as { id: string; name: string }[]).map((l) => [l.id, l.name]));
    const name = new Map(members.map((m) => [m.user_id, m.name]));
    for (const l of (leads ?? []) as unknown as { id: string; first_name: string | null; last_name: string | null; assigned_to: string | null; list_id: string | null; tags: string[] | null }[]) {
      people.set(l.id, {
        id: l.id,
        name: [l.first_name, l.last_name].filter(Boolean).join(" "),
        assigned_to: l.assigned_to ? (name.get(l.assigned_to) ?? null) : null,
        contact: !!l.tags?.includes("other"),
        stage: l.list_id ? (stage.get(l.list_id) ?? null) : null,
      });
    }
  }

  return apiPaginated(
    rows.map(({ matched_lead_id, ...r }) => ({ ...r, person: matched_lead_id ? (people.get(matched_lead_id) ?? null) : null })),
    { page, pageSize: PAGE_SIZE, total: count ?? 0, totalPages: Math.ceil((count ?? 0) / PAGE_SIZE) },
  );
}
