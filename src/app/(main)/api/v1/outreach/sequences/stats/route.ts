import { NextRequest } from "next/server";
import { authenticateRequest } from "@/lib/api/auth";
import { apiSuccess, apiUnauthorized, apiForbidden, apiError, apiValidationError } from "@/lib/api/response";
import { createRequestLogger } from "@/lib/logger";
import { scopedClient } from "@/lib/supabase/scoped";
import { fetchAllRows, type PageResult } from "@/lib/supabase/paginate";
import { getFeatureAccess } from "@/industries/_loader";
import { FEATURES } from "@/industries/_registry";
import { isOutreachChannel } from "@/industries/_shared/features/outreach/lib/channel";
import { ownPeopleOnly } from "@/industries/_shared/features/outreach/lib/people";
import { countEnrollments } from "@/industries/_shared/features/outreach/lib/sequence-report";

const PLANS_AT_ONCE = 5;

// GET /api/v1/outreach/sequences/stats?channel=email|sms — per active plan: how many people are getting it now and how
// many replied. Its own route so the list of plans shows without waiting for the counting.
export async function GET(request: NextRequest) {
  const auth = await authenticateRequest();
  if (!auth) return apiUnauthorized();
  if (!getFeatureAccess(auth.industryId, FEATURES.OUTREACH)) return apiForbidden();

  const channel = request.nextUrl.searchParams.get("channel");
  if (!isOutreachChannel(channel)) return apiValidationError({ channel: ["Must be one of: email, sms"] });

  const db = await scopedClient(auth);
  const by = { assignedTo: ownPeopleOnly(auth) ? auth.userId : null, liveLeadsOnly: true };

  try {
    const plans = await fetchAllRows<{ id: string }>((from, to) =>
      db.from("email_sequences").select("id").eq("status", "active").eq("channel", channel).order("id").range(from, to) as unknown as PromiseLike<PageResult<{ id: string }>>
    );
    const stats: { id: string; gettingNow: number; replied: number }[] = [];
    for (let i = 0; i < plans.length; i += PLANS_AT_ONCE) {
      stats.push(
        ...(await Promise.all(
          plans.slice(i, i + PLANS_AT_ONCE).map(async ({ id }) => {
            const [gettingNow, replied] = await Promise.all([
              countEnrollments(db, id, { ...by, status: "active" }),
              countEnrollments(db, id, { ...by, stopReason: "replied" }),
            ]);
            return { id, gettingNow, replied };
          })
        ))
      );
    }
    return apiSuccess(stats);
  } catch (err) {
    createRequestLogger({ requestId: crypto.randomUUID(), method: "GET", path: "/api/v1/outreach/sequences/stats" }).error(
      { err },
      "plan stats failed"
    );
    return apiError("DB_ERROR", "Failed to count", 500);
  }
}
