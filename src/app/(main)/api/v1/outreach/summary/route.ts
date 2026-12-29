import { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/api/auth";
import { apiSuccess, apiUnauthorized, apiForbidden, apiError, apiValidationError } from "@/lib/api/response";
import { createRequestLogger } from "@/lib/logger";
import { scopedClient } from "@/lib/supabase/scoped";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { isOutreachChannel } from "@/industries/_shared/features/outreach/lib/channel";
import { buildDraftsQuery, type DraftPart } from "@/industries/_shared/features/outreach/lib/draft-scope";
import { companyToday, draftParts } from "@/industries/_shared/features/outreach/lib/draft-groups";
import { buildPeopleQuery, PEOPLE_VIEWS } from "@/industries/_shared/features/outreach/lib/people";

// GET /api/v1/outreach/summary?channel=email|sms — the numbers on top of the Outreach page and on its filters.
// Count queries only (a row list stops at 1,000). One failed read fails the answer: never a made-up zero.
export async function GET(request: NextRequest) {
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!getFeatureAccess(auth.industryId, FEATURES.OUTREACH)) return apiForbidden();

  const channel = request.nextUrl.searchParams.get("channel");
  if (!isOutreachChannel(channel)) return apiValidationError({ channel: ["Must be one of: email, sms"] });

  const db = await scopedClient(auth);

  const count = async (query: PromiseLike<{ count: number | null; error: { message: string } | null }>) => {
    const { count: n, error } = await query;
    if (error) throw new Error(`outreach summary: ${error.message}`);
    return n ?? 0;
  };

  try {
    const [you, edgex, failedParts, today] = await Promise.all([
      draftParts(db, auth, channel, "you"),
      draftParts(db, auth, channel, "edgex"),
      draftParts(db, auth, channel, "failed"),
      companyToday(db, auth.tenantId),
    ]);

    const drafts = async (parts: DraftPart[], due: "today" | "all", only?: "late") => {
      const each = await Promise.all(
        parts.map((part) => {
          let q = buildDraftsQuery(
            db,
            auth,
            { due, channel, part },
            "id, leads!inner(id), sequence_enrollments!inner(id)",
            { count: "exact", head: true }
          );
          if (only === "late") q = q.lt(part.todayEnds ? "scheduled_send_at" : "due_at", today.start);
          return count(q);
        })
      );
      return each.reduce((sum, n) => sum + n, 0);
    };

    const [toSend, late, edgexDue, edgexLate, failed, ...views] = await Promise.all([
      drafts(you, "today"),
      drafts(you, "today", "late"),
      drafts(edgex, "today"),
      drafts(edgex, "today", "late"),
      drafts(failedParts, "all"),
      ...PEOPLE_VIEWS.map((view) =>
        count(buildPeopleQuery(db, auth, { view, channel }, "id, leads!inner(id)", { count: "exact", head: true }))
      ),
    ]);
    const people = Object.fromEntries(PEOPLE_VIEWS.map((view, i) => [view, views[i]]));

    return apiSuccess({ toSend, late, edgexDue, edgexLate, failed, replied: people.replied, people });
  } catch (err) {
    createRequestLogger({ requestId: crypto.randomUUID(), method: "GET", path: "/api/v1/outreach/summary" }).error(
      { err },
      "outreach summary failed"
    );
    return apiError("DB_ERROR", "Failed to count", 500);
  }
}
