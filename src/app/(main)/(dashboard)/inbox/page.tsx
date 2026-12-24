import { notFound, redirect } from "next/navigation";
import { getCurrentUserTenant } from "@/lib/supabase/queries";
import { createClient, createServiceClient } from "@/lib/supabase/server";
import { InboxUI } from "@/components/dashboard/inbox/InboxUI";
import { isInboxScopeRestricted, resolveInboxLeadScope, restrictedConversationFilter, visibleLeadIdsAmong } from "@/lib/inbox/scope";
import { canSeeNav } from "@/lib/api/permissions";
import { acceptRequiredChannelIds } from "@/lib/inbox/claim";
import { allWhatsappVisible } from "@/lib/inbox/contact-privacy";
import { toClientConversations } from "@/lib/inbox/conversation-shape";

export default async function InboxPage() {
  const tenantData = await getCurrentUserTenant();
  if (!tenantData) redirect("/login");
  if (!canSeeNav(tenantData.permissions, "/inbox")) notFound();

  const supabase = await createServiceClient();
  const tenantId = tenantData.tenant.id;

  const buildChannelsQuery = () =>
    supabase
      .from("inbox_channels")
      .select("id, provider, display_name, external_account_id, status")
      .eq("tenant_id", tenantId)
      .eq("status", "active")
      .order("created_at", { ascending: true });

  const buildConversationsQuery = (restrictedFilter: string | null) => {
    let q = supabase
      .from("conversations")
      .select("*, inbox_channels(id, provider, display_name, accept_required:meta->accept_required)")
      .eq("tenant_id", tenantId)
      .eq("status", "open")
      .order("last_message_at", { ascending: false, nullsFirst: false })
      .limit(50);
    if (restrictedFilter !== null) q = q.or(restrictedFilter);
    return q;
  };

  // Scoping: same rule as the API route (src/lib/inbox/scope.ts) — a restricted
  // (own/branch) viewer is narrowed to the leads their open conversations actually
  // reference; everyone else (owner/admin, or a leadScope:"all" position) is
  // unrestricted, same as before.
  const scope = resolveInboxLeadScope({
    tenantId,
    userId: tenantData.userId,
    branchId: tenantData.branchId,
    permissions: tenantData.permissions,
  });

  let channelsResult: { data: unknown[] | null };
  let conversationsResult: { data: unknown[] | null };
  let visibleIds: string[] | null = null; // null = unrestricted (EDGEX-277 Stage tag)

  if (isInboxScopeRestricted(scope)) {
    const { data: candidateRows } = await supabase
      .from("conversations")
      .select("lead_id")
      .eq("tenant_id", tenantId)
      .eq("status", "open")
      .not("lead_id", "is", null);
    const candidateLeadIds = Array.from(
      new Set((candidateRows ?? []).map((r: { lead_id: string }) => r.lead_id))
    );
    const userClient = await createClient();
    const visibleLeadIds = await visibleLeadIdsAmong(
      { user: userClient, service: supabase },
      tenantId,
      scope,
      candidateLeadIds
    );

    visibleIds = visibleLeadIds;
    // Leads they can see, plus every website chat when they can open the Inbox (readable by all Inbox users).
    const filter = restrictedConversationFilter(visibleLeadIds, canSeeNav(tenantData.permissions, "/inbox"), {
      userId: tenantData.userId,
      channelIds: await acceptRequiredChannelIds(supabase, tenantId),
      all: await allWhatsappVisible(supabase, tenantId),
    });

    channelsResult = await buildChannelsQuery();
    conversationsResult = filter === null ? { data: [] } : await buildConversationsQuery(filter);
  } else {
    // Parallel fetch: channels + first page of conversations
    [channelsResult, conversationsResult] = await Promise.all([
      buildChannelsQuery(),
      buildConversationsQuery(null),
    ]);
  }

  const channels = (channelsResult.data ?? []) as Array<{
    id: string;
    provider: string;
    display_name: string;
    external_account_id: string;
    status: string;
  }>;

  const conversations = await toClientConversations(
    supabase,
    { tenantId, userId: tenantData.userId, role: tenantData.role, permissions: tenantData.permissions },
    (conversationsResult.data ?? []) as Array<Record<string, unknown>>,
    visibleIds,
  );

  return (
    <div className="flex flex-col h-[calc(100vh_-_90px_-_var(--notification-stack-h,0px))]">
      <InboxUI
        tenantId={tenantData.tenant.id}
        userId={tenantData.userId}
        userRole={tenantData.role}
        initialChannels={channels}
        initialConversations={conversations}
      />
    </div>
  );
}
