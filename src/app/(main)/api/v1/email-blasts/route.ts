import { NextRequest } from "next/server";
import { requireEmailCampaignsAccess } from "@/lib/email/outbound/api-guard";
import { apiPaginated, apiSuccess, apiValidationError, apiServiceUnavailable } from "@/lib/api/response";
import { validate, required, optionalMaxLength } from "@/lib/api/validation";
import { filterTreeSchema } from "@/lib/filters/schema";
import { EMPTY_TREE } from "@/lib/filters/types";
import { createRequestLogger } from "@/lib/logger";
import { parseBlastListFilters } from "@/lib/outbound/blast-list";

// GET /api/v1/email-blasts — paginated list. Optional ?status=draft|scheduled|sent|attention and ?q= (part of the name).
export async function GET(request: NextRequest) {
  const requestId = crypto.randomUUID();
  const log = createRequestLogger({ requestId, method: "GET", path: "/api/v1/email-blasts" });

  const guard = await requireEmailCampaignsAccess();
  if (!guard.ok) return guard.response;
  const { db } = guard;

  const { searchParams } = new URL(request.url);
  const page = Math.max(1, Number(searchParams.get("page")) || 1);
  const pageSize = Math.min(100, Math.max(1, Number(searchParams.get("pageSize")) || 20));
  const from = (page - 1) * pageSize;
  const to = from + pageSize - 1;

  const parsedFilters = parseBlastListFilters(searchParams);
  if (!parsedFilters.ok) return apiValidationError(parsedFilters.errors);
  const { statuses, namePattern } = parsedFilters.filters;

  let query = db.from("email_blasts").select("*", { count: "exact" }).is("deleted_at", null);
  if (statuses) query = query.in("status", [...statuses]);
  if (namePattern) query = query.ilike("name", namePattern);
  const { data, error, count } = await query
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(from, to);

  if (error) {
    log.error({ err: error }, "Failed to list email blasts");
    return apiServiceUnavailable("Failed to list email campaigns");
  }

  const total = count ?? 0;
  return apiPaginated(data ?? [], { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) });
}

// POST /api/v1/email-blasts — create a draft. A draft is inert until /send,
// but only reps trusted to send should be able to stage one — same posture
// as sms/blasts POST.
export async function POST(request: NextRequest) {
  const requestId = crypto.randomUUID();
  const log = createRequestLogger({ requestId, method: "POST", path: "/api/v1/email-blasts" });

  const guard = await requireEmailCampaignsAccess();
  if (!guard.ok) return guard.response;
  const { auth, db } = guard;

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return apiValidationError({ body: ["Request body must be a JSON object"] });

  const { valid, errors } = validate(body as Record<string, unknown>, {
    name: [required("name"), optionalMaxLength(200)],
    subject_template: [required("subject_template"), optionalMaxLength(200)],
    body_template: [required("body_template")],
  });
  if (!valid) return apiValidationError(errors);
  const name = String((body as Record<string, unknown>).name).trim();
  if (!name) return apiValidationError({ name: ["name is required"] });

  const audienceFilterRaw = (body as Record<string, unknown>).audience_filter ?? EMPTY_TREE;
  const parsed = filterTreeSchema.safeParse(audienceFilterRaw);
  if (!parsed.success) {
    return apiValidationError({ audience_filter: [parsed.error.issues.map((i) => i.message).join("; ") || "invalid filter tree"] });
  }

  const { data, error } = await db
    .from("email_blasts")
    .insert({
      name,
      subject_template: (body as Record<string, unknown>).subject_template,
      body_template: (body as Record<string, unknown>).body_template,
      from_name_override: (body as Record<string, unknown>).from_name_override ?? null,
      audience_filter: parsed.data,
      status: "draft",
      created_by: auth.userId,
    })
    .select("*")
    .single();

  if (error) {
    log.error({ err: error }, "Failed to create email blast");
    return apiServiceUnavailable("Failed to create email campaign");
  }

  return apiSuccess(data, 201);
}
