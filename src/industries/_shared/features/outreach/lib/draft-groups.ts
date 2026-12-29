import type { AuthContext } from "@/lib/api/auth";
import { fetchAllRows, type PageResult } from "@/lib/supabase/paginate";
import type { ScopedClient } from "@/lib/supabase/scoped";
import type { OutreachChannel } from "./channel";
import type { DraftPart, NeedsGroup } from "./draft-scope";
import { edgexSends } from "./edgex-sends";

// The two groups of the Outreach page. One definition for the list, the counts and "select all".
// "EdgeX sends it" spans two tables (the plan is auto_send OR the draft has a planned time), which one PostgREST filter
// cannot say, so a group is one or more queries whose results never overlap.

const PLAN_IDS_PER_FILTER = 100;

export async function draftParts(
  db: ScopedClient,
  auth: AuthContext,
  channel: OutreachChannel,
  needs: NeedsGroup
): Promise<DraftPart[]> {
  // Nothing goes out by itself: every message waits for a person.
  if (!(await edgexSends(auth.industryId, auth.tenantId, channel))) return needs === "you" ? [{}] : [];

  const plans = await fetchAllRows<{ id: string }>((from, to) =>
    db.from("email_sequences").select("id").eq("auto_send", true).order("id").range(from, to) as unknown as PromiseLike<PageResult<{ id: string }>>
  );
  const chunks: string[][] = [];
  for (let i = 0; i < plans.length; i += PLAN_IDS_PER_FILTER) chunks.push(plans.slice(i, i + PLAN_IDS_PER_FILTER).map((p) => p.id));

  if (needs === "you") return [{ planned: false, notInPlans: chunks }];
  return [
    { planned: true, notInPlans: chunks, orFailed: true },
    ...chunks.map((inPlans) => ({ inPlans, orFailed: true })),
  ];
}
