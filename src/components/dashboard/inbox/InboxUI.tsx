"use client";

import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { useSearchParams, useRouter, usePathname } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { ConversationList } from "./ConversationList";
import { MessageThread } from "./MessageThread";
import type { TemplatePick } from "./TemplatePicker";
import { ContactPanel } from "./ContactPanel";
import { HandoverDialog, type HandoverMember } from "./HandoverDialog";
import { ownerOf, rowMustAccept } from "@/lib/inbox/claim-rules";
import { mergeById, mergeUnion, useQuietPoll } from "@/lib/inbox/quiet-refresh";
import { toast } from "sonner";
import { ChatTextIcon } from "@/components/icons";

interface Channel {
  id: string;
  provider: string;
  display_name: string;
  external_account_id: string;
  status: string;
}

type ConversationRow = Record<string, unknown>;
type MessageRow = Record<string, unknown>;
const PAGE = 50; // messages per page, the API's default

interface InboxUIProps {
  tenantId: string;
  userId: string;
  userRole: string;
  initialChannels: Channel[];
  initialConversations: ConversationRow[];
}

export function InboxUI({
  tenantId,
  userId,
  userRole,
  initialChannels,
  initialConversations,
}: InboxUIProps) {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const [conversations, setConversations] = useState<ConversationRow[]>(initialConversations);
  const [selectedId, setSelectedId] = useState<string | null>(searchParams.get("conversation"));
  const [messages, setMessages] = useState<MessageRow[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  // The server sends a chat's newest 50 messages; older ones come 50 at a time from "Load older messages".
  const [hasOlder, setHasOlder] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [filterStatus, setFilterStatus] = useState<"open" | "closed" | "all">("open");
  const [filterAssignee, setFilterAssignee] = useState<"all" | "mine" | "unassigned">("all");
  const [filterChannel, setFilterChannel] = useState<string | "all">("all");
  // Website chats: who can be handed a chat (and a name for whoever is handling one), plus the hand-over window.
  const [members, setMembers] = useState<HandoverMember[]>([]);
  const [membersLoaded, setMembersLoaded] = useState(false);
  const [handoverOpen, setHandoverOpen] = useState(false);

  // Deep-link from a notification (/inbox?conversation=<id>): select the conversation.
  // Reacts to param changes even when already mounted on /inbox (router.push only swaps
  // the query string — no remount), then strips the param (matches the ?edit=1 pattern).
  const conversationParam = searchParams.get("conversation");
  useEffect(() => {
    if (conversationParam) {
      setSelectedId(conversationParam);
      router.replace(pathname);
    }
  }, [conversationParam, router, pathname]);

  const selectedConv = conversations.find((c) => c.id === selectedId) ?? null;

  // The people who can open the Inbox. Used for the hand-over picker and to name whoever is handling a chat.
  useEffect(() => {
    let cancelled = false;
    fetch("/api/v1/inbox/handover-targets")
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => { if (!cancelled && json?.data) { setMembers(json.data as HandoverMember[]); setMembersLoaded(true); } })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const ownerNames = useMemo(() => Object.fromEntries(members.map((m) => [m.user_id, m.name])), [members]);
  const selectedOwnerId = (selectedConv?.assigned_to_user_id as string | null) ?? null;
  // On a website chat only the person handling it (or an admin) may change it. Everyone else reads.
  const canManageSelected =
    !selectedConv || !rowMustAccept(selectedConv)
      ? true
      : userRole === "owner" ||
        userRole === "admin" ||
        ownerOf({
          assignee_type: selectedConv.assignee_type as string | null,
          assigned_to_user_id: selectedConv.assigned_to_user_id as string | null,
        }) === userId;

  // The chat open right now, for async work that must drop its result if the person moved on.
  const selectedIdRef = useRef(selectedId);
  useEffect(() => {
    selectedIdRef.current = selectedId;
  }, [selectedId]);

  // Fetch messages for selected conversation
  const fetchMessages = useCallback(async (convId: string) => {
    setLoadingMessages(true);
    try {
      const res = await fetch(`/api/v1/inbox/conversations/${convId}/messages`);
      if (res.ok) {
        const json = await res.json() as { data: MessageRow[] };
        if (selectedIdRef.current !== convId) return; // the person moved to another chat meanwhile
        const rows = json.data ?? [];
        setMessages(rows);
        setHasOlder(rows.length === PAGE);
      }
    } finally {
      setLoadingMessages(false);
    }
  }, []);

  // Background refresh of the open chat: merges by id, never shows "Loading…", never replaces the list when nothing changed.
  const refreshOpenChat = useCallback(async (convId: string) => {
    const res = await fetch(`/api/v1/inbox/conversations/${convId}/messages`);
    if (!res.ok) throw new Error("messages refresh failed");
    const json = await res.json() as { data: MessageRow[] };
    if (selectedIdRef.current !== convId) return; // the person moved to another chat meanwhile
    setMessages((prev) => mergeUnion(prev, json.data ?? []));
  }, []);

  const loadOlder = useCallback(async () => {
    const convId = selectedIdRef.current;
    const oldest = messages[0]?.created_at as string | undefined;
    if (!convId || !oldest || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const qs = new URLSearchParams({ before: oldest, limit: String(PAGE) });
      const res = await fetch(`/api/v1/inbox/conversations/${convId}/messages?${qs}`);
      if (!res.ok) throw new Error("older messages failed");
      const rows = ((await res.json()) as { data: MessageRow[] }).data ?? [];
      if (selectedIdRef.current !== convId) return;
      const known = new Set(messages.map((m) => m.id));
      // `before` is inclusive, so a page can be all repeats: stop then, or the button would loop on the same rows.
      setHasOlder(rows.length === PAGE && rows.some((r) => !known.has(r.id)));
      setMessages((prev) => mergeUnion(prev, rows));
    } catch {
      if (selectedIdRef.current === convId) toast.error("Couldn't load older messages");
    } finally {
      setLoadingOlder(false);
    }
  }, [messages, loadingOlder]);

  useEffect(() => {
    // Always start a newly opened chat from an empty thread, so the quiet refresh can never mix two chats.
    setMessages([]);
    setHasOlder(false);
    setLoadingOlder(false);
    if (selectedId) fetchMessages(selectedId);
  }, [selectedId, fetchMessages]);

  // Reload conversation list when filters change
  const reloadConversations = useCallback(async () => {
    const qs = new URLSearchParams();
    if (filterStatus !== "all") qs.set("status", filterStatus);
    if (filterAssignee !== "all") qs.set("assignee", filterAssignee);
    if (filterChannel !== "all") qs.set("channel_id", filterChannel);
    qs.set("limit", "50");
    const res = await fetch(`/api/v1/inbox/conversations?${qs}`);
    if (res.ok) {
      const json = await res.json() as { data: ConversationRow[] };
      setConversations((prev) => mergeById(prev, json.data ?? []));
    }
    return res.ok;
  }, [filterStatus, filterAssignee, filterChannel]);

  useEffect(() => {
    reloadConversations();
  }, [reloadConversations]);

  // Safety net under the live feed: every 12 s while the tab is visible, quietly bring the list and the open chat up to date.
  const quietSync = useQuietPoll(
    async () => {
      // The open chat first, so a new message doesn't wait for the list. The list still loads if the chat fails.
      const open = selectedIdRef.current;
      let chatOk = true;
      if (open) await refreshOpenChat(open).catch(() => { chatOk = false; });
      const listOk = await reloadConversations();
      if (!listOk || !chatOk) throw new Error("inbox refresh failed");
    },
    12_000,
  );
  const quietSyncRef = useRef(quietSync);
  useEffect(() => {
    quietSyncRef.current = quietSync;
  }, [quietSync]);

  // Live realtime: a chat's signal row changed (ids and times only, never message text) means "look again". Same quiet path
  // as the 12 s backup, so the two can never disagree. A second look 1.5 s later covers the moment between the message
  // arriving and the chat's preview / owner being updated. The channel is made once per tenant (not once per opened chat),
  // so no events fall in a gap.
  useEffect(() => {
    const supabase = createClient();
    let later: ReturnType<typeof setTimeout> | null = null;
    const onEvent = () => {
      void quietSyncRef.current();
      if (later) clearTimeout(later);
      later = setTimeout(() => void quietSyncRef.current(), 1500);
    };

    // Join only once the session is loaded. A join sent earlier goes out as `anon`, is refused, and is never retried
    // (EDGEX-309). If loading fails, join anyway: the poll still covers us.
    let channel: ReturnType<typeof supabase.channel> | null = null;
    let gone = false;
    void supabase.realtime.setAuth().catch(() => {}).then(() => {
      if (gone) return;
      channel = supabase
        .channel(`inbox-signals-${tenantId}`)
        .on(
          "postgres_changes",
          { event: "INSERT", schema: "public", table: "inbox_chat_signals", filter: `tenant_id=eq.${tenantId}` },
          onEvent,
        )
        .on(
          "postgres_changes",
          { event: "UPDATE", schema: "public", table: "inbox_chat_signals", filter: `tenant_id=eq.${tenantId}` },
          onEvent,
        )
        .subscribe();
    });

    return () => {
      if (later) clearTimeout(later);
      gone = true;
      if (channel) supabase.removeChannel(channel);
    };
  }, [tenantId]);

  // A send that wasn't accepted always says why (toast). On 502 the failed bubble exists, so sync to show it.
  const reportSendFailure = async (res: Response) => {
    toast.error(await apiMessage(res, "Message not sent"));
    if (res.status === 502) void quietSync();
  };

  const postMessage = (body: Record<string, unknown> | FormData) =>
    fetch(`/api/v1/inbox/conversations/${selectedId}/messages`, {
      method: "POST",
      ...(body instanceof FormData
        ? { body }
        : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
    });

  /** Returns false when nothing was sent, so the composer can give the typed text back. */
  const handleSend = async (content: string, approveDraftId?: string, files?: File[]): Promise<boolean> => {
    if (!selectedId) return false;

    // The provider only lets ONE attachment ride a single message, so multiple picked
    // files become multiple sequential sends — the caption/content text rides with the
    // FIRST file only (or alone, if there's no file at all).
    if (files && files.length > 0) {
      let ok = true;
      for (let i = 0; i < files.length; i++) {
        const form = new FormData();
        if (i === 0 && content) form.append("content", content);
        form.append("file", files[i]);
        const res = await postMessage(form);
        if (!res.ok) {
          ok = false;
          await reportSendFailure(res); // one toast per failed file
        }
      }
      if (ok) void quietSync();
      return ok;
    }

    const body: Record<string, string> = { content };
    if (approveDraftId) body.approve_draft_id = approveDraftId;
    const res = await postMessage(body);
    if (res.ok) {
      // Show it right away (the live feed would also add it, but must not be the only way)
      void quietSync();
      return true;
    }
    await reportSendFailure(res);
    return false;
  };

  const handleSendTemplate = async (template: TemplatePick): Promise<boolean> => {
    if (!selectedId) return false;
    const res = await postMessage({ template });
    if (res.ok) {
      void quietSync();
      return true;
    }
    await reportSendFailure(res);
    return false;
  };

  const handleRetry = async (messageId: string) => {
    if (!selectedId) return;
    const res = await postMessage({ retry_message_id: messageId });
    if (res.ok) void quietSync();
    else await reportSendFailure(res);
  };

  const apiMessage = async (res: Response, fallback: string): Promise<string> => {
    const json = await res.json().catch(() => null) as { error?: { message?: string } } | null;
    return json?.error?.message ?? fallback;
  };

  // "Accept this chat": the first person wins. If someone was faster, say who. Used by the thread's button and the list row.
  const acceptChat = async (id: string): Promise<boolean> => {
    const res = await fetch(`/api/v1/inbox/conversations/${id}/claim`, { method: "POST" });
    if (res.ok) toast.success("You're handling this chat");
    else toast.error(await apiMessage(res, "Couldn't accept this chat"));
    await reloadConversations();
    if (selectedIdRef.current === id) await refreshOpenChat(id).catch(() => {});
    return res.ok;
  };

  const handleAccept = async () => {
    if (!selectedId) return;
    await acceptChat(selectedId);
  };

  // Accept from the list: then open that chat (a newly opened chat loads its messages on its own).
  const handleRowAccept = async (id: string) => {
    await acceptChat(id);
    setSelectedId(id);
  };

  const moveChat = async (toUserId: string, success: string): Promise<boolean> => {
    if (!selectedId) return false;
    const res = await fetch(`/api/v1/inbox/conversations/${selectedId}/handover`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ to_user_id: toUserId }),
    });
    if (res.ok) toast.success(success);
    else toast.error(await apiMessage(res, "Couldn't move this chat"));
    await reloadConversations();
    await refreshOpenChat(selectedId).catch(() => {});
    return res.ok;
  };

  // An owner/admin takes a chat over without waiting for a hand-over.
  const handleTakeOver = async () => { await moveChat(userId, "You took over this chat"); };

  const handleHandover = async (toUserId: string) => {
    const name = ownerNames[toUserId] ?? "your teammate";
    if (await moveChat(toUserId, `Chat handed to ${name}`)) setHandoverOpen(false);
  };

  const handleApproveDraft = async (draftId: string) => {
    if (!selectedId) return;
    const res = await fetch(`/api/v1/inbox/conversations/${selectedId}/draft`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ draft_message_id: draftId }),
    });
    if (!res.ok) await reportSendFailure(res);
    await refreshOpenChat(selectedId).catch(() => {});
    reloadConversations();
  };

  return (
    <div className="flex h-full overflow-hidden border rounded-lg bg-white">
      {/* Left pane: conversation list */}
      <div className="w-80 shrink-0 border-r flex flex-col">
        <ConversationList
          conversations={conversations}
          channels={initialChannels}
          selectedId={selectedId}
          onSelect={setSelectedId}
          filterStatus={filterStatus}
          filterAssignee={filterAssignee}
          filterChannel={filterChannel}
          onFilterStatus={setFilterStatus}
          onFilterAssignee={setFilterAssignee}
          onFilterChannel={setFilterChannel}
          currentUserId={userId}
          ownerNames={ownerNames}
          onAccept={handleRowAccept}
          userRole={userRole}
        />
      </div>

      {/* Middle pane: thread + composer */}
      <div className="flex-1 flex flex-col min-w-0 border-r">
        {selectedConv ? (
          <MessageThread
            conversation={selectedConv}
            messages={messages}
            loading={loadingMessages}
            hasOlder={hasOlder}
            loadingOlder={loadingOlder}
            onLoadOlder={loadOlder}
            currentUserId={userId}
            userRole={userRole}
            onSend={handleSend}
            onRetry={handleRetry}
            onApproveDraft={handleApproveDraft}
            ownerName={selectedOwnerId ? ownerNames[selectedOwnerId] ?? null : null}
            onAccept={handleAccept}
            onTakeOver={handleTakeOver}
            onHandover={() => setHandoverOpen(true)}
            onSendTemplate={handleSendTemplate}
          />
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center text-muted-foreground gap-2">
            <ChatTextIcon className="w-10 h-10 opacity-30" />
            <p className="text-sm">Select a conversation to start messaging</p>
          </div>
        )}
      </div>

      {/* Right pane: contact / lead profile */}
      <div className="w-72 shrink-0">
        <ContactPanel
          conversation={selectedConv}
          userRole={userRole}
          onConversationUpdate={reloadConversations}
          ownerName={selectedOwnerId ? ownerNames[selectedOwnerId] ?? null : null}
          canManage={canManageSelected}
          members={members}
          membersLoaded={membersLoaded}
        />
      </div>

      <HandoverDialog
        open={handoverOpen}
        onOpenChange={setHandoverOpen}
        members={members}
        currentUserId={userId}
        contactName={
          ((selectedConv?.contact_display_name as string | null) ||
            (selectedConv?.contact_phone as string | null) ||
            "this visitor")
        }
        onConfirm={handleHandover}
      />
    </div>
  );
}
