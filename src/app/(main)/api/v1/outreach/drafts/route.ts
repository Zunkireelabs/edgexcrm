import { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/api/auth";
import { apiSuccess, apiPaginated, apiUnauthorized, apiForbidden, apiError, apiValidationError } from "@/lib/api/response";
import { scopedClient } from "@/lib/supabase/scoped";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { isOutreachChannel, type OutreachChannel } from "@/industries/_shared/features/outreach/lib/channel";
import { buildDraftsQuery, cleanUuid, isNeedsGroup, type DraftPart } from "@/industries/_shared/features/outreach/lib/draft-scope";
import { draftParts } from "@/industries/_shared/features/outreach/lib/draft-groups";

const MAX_PAGE_SIZE = 100;

// GET /api/v1/outreach/drafts?due=today|all&assigned_to=<uuid>&lead_id=<uuid>&channel=email|sms[&page=1&pageSize=50][&needs=you|edgex|failed]
//
// `needs` (with `page` and `channel`) narrows to one group of the Outreach page: see lib/draft-groups.ts.
//
// With `page` the answer is one PAGE (default 50, max 100) plus meta.total — the Today list uses this, so it stays fast
// and honest with thousands of drafts. Without `page` it returns every match in one go (the old shape); PostgREST caps
// that at 1,000 rows, so new callers should page or narrow with lead_id.
export async function GET(request: NextRequest) {
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!getFeatureAccess(auth.industryId, FEATURES.OUTREACH)) return apiForbidden();

  const db = await scopedClient(auth);
  const { searchParams } = new URL(request.url);
  const due = searchParams.get("due") === "today" ? "today" : "all";
  const filters = {
    due,
    assignedTo: cleanUuid(searchParams.get("assigned_to")),
    leadId: cleanUuid(searchParams.get("lead_id")),
    channel: isOutreachChannel(searchParams.get("channel")) ? (searchParams.get("channel") as OutreachChannel) : null,
  } as const;

  const needs = searchParams.get("needs");
  const pageParam = searchParams.get("page");
  if (needs !== null && !(isNeedsGroup(needs) && filters.channel && pageParam !== null)) {
    return apiValidationError({ needs: ["Must be you, edgex or failed, with a channel and a page"] });
  }
  if (pageParam !== null) {
    const page = Math.max(1, parseInt(pageParam, 10) || 1);
    const pageSize = Math.min(MAX_PAGE_SIZE, Math.max(1, parseInt(searchParams.get("pageSize") || "50", 10) || 50));
    const from = (page - 1) * pageSize;

    // due_at then id: a stable order, so a draft never appears on two pages (or none) while paging
    const list = (part?: DraftPart) =>
      buildDraftsQuery(db, auth, { ...filters, part }, undefined, { count: "exact" })
        .order(part?.planned ? "scheduled_send_at" : "due_at", { ascending: true })
        .order("id", { ascending: true });
    const answer = (rows: unknown[], total: number) =>
      apiPaginated(rows, { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) });

    if (!isNeedsGroup(needs)) {
      const { data, error, count } = await list().range(from, from + pageSize - 1);
      if (error) return apiError("DB_ERROR", "Failed to fetch messages", 500);
      return answer(data ?? [], count ?? 0);
    }

    // A group can be several queries: count each, then take the rows of this page from them in turn.
    const parts = await draftParts(db, auth, filters.channel!, needs);
    const counts = await Promise.all(
      parts.map((part) => buildDraftsQuery(db, auth, { ...filters, part }, undefined, { count: "exact", head: true }))
    );
    if (counts.some((c) => c.error)) return apiError("DB_ERROR", "Failed to fetch messages", 500);
    const rows: unknown[] = [];
    let before = 0;
    for (const [i, part] of parts.entries()) {
      const count = counts[i].count ?? 0;
      const start = Math.max(0, from - before);
      before += count;
      if (rows.length >= pageSize || start >= count) continue;
      const { data, error } = await list(part).range(start, start + (pageSize - rows.length) - 1);
      if (error) return apiError("DB_ERROR", "Failed to fetch messages", 500);
      rows.push(...(data ?? []));
    }
    return answer(rows, before);
  }

  const { data, error } = await buildDraftsQuery(db, auth, filters).order("due_at", { ascending: true });
  if (error) return apiError("DB_ERROR", "Failed to fetch messages", 500);
  return apiSuccess(data ?? []);
}
