"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { ChatTextIcon, MagnifyingGlassIcon, PhoneIcon, UserIcon, XIcon } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { providerLabel } from "@/lib/inbox/provider-label";
import { ownerOf, requiresClaim } from "@/lib/inbox/claim-rules";
import { readNeedsHuman } from "@/lib/inbox/ai-reply/config";
import { formatDate } from "@/lib/date";
import { ViewSwitch } from "@/components/ui/view-switch";
import { InboxFilterMenu } from "./InboxFilterMenu";
import { matchesSearch } from "@/lib/inbox/conversation-search";
import { groupConversations } from "@/lib/inbox/group-conversations";

type ConversationRow = Record<string, unknown>;

interface Channel {
  id: string;
  provider: string;
  display_name: string;
  external_account_id: string;
  status: string;
}

interface ConversationListProps {
  conversations: ConversationRow[];
  channels: Channel[];
  selectedId: string | null;
  onSelect: (id: string) => void;
  filterStatus: "open" | "closed" | "all";
  filterAssignee: "all" | "mine" | "unassigned";
  filterChannel: string | "all";
  onFilterStatus: (v: "open" | "closed" | "all") => void;
  onFilterAssignee: (v: "all" | "mine" | "unassigned") => void;
  onFilterChannel: (v: string | "all") => void;
  currentUserId: string;
  /** user id -> name, to say who is handling a website chat. Optional. */
  ownerNames?: Record<string, string>;
}

function formatRelative(ts: string | null | undefined): string {
  if (!ts) return "";
  const date = new Date(ts);
  const now = new Date();
  const diff = now.getTime() - date.getTime();
  const mins = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const days = Math.floor(diff / 86400000);
  if (mins < 1) return "just now";
  if (mins < 60) return `${mins}m`;
  if (hours < 24) return `${hours}h`;
  if (days < 7) return `${days}d`;
  return formatDate(date);
}

export function ConversationList({
  conversations,
  channels,
  selectedId,
  onSelect,
  filterStatus,
  filterAssignee,
  filterChannel,
  onFilterStatus,
  onFilterAssignee,
  onFilterChannel,
  currentUserId,
  ownerNames,
}: ConversationListProps) {
  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  // "/" anywhere on the Inbox page jumps to search, unless the person is already typing somewhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const filtered = useMemo(() => {
    return conversations.filter((c) => {
      if (filterChannel !== "all" && c.channel_id !== filterChannel) return false;
      return matchesSearch(c, query);
    });
  }, [conversations, filterChannel, query]);

  // Open: grouped by what needs doing. Closed / All: one flat list, newest first (server order).
  const sections = useMemo(
    () =>
      filterStatus === "open"
        ? groupConversations(filtered, currentUserId).map((g) => ({ key: g.key as string, title: g.title as string | null, rows: g.rows }))
        : [{ key: "all", title: null as string | null, rows: filtered }],
    [filtered, filterStatus, currentUserId],
  );

  // Open conversations currently loaded (the number next to "Open").
  const openCount = useMemo(() => conversations.filter((c) => c.status === "open").length, [conversations]);

  // One chip per filter that is on. Status lives in the switch, not here.
  const activeFilters: { key: string; label: string; clear: () => void }[] = [];
  if (filterAssignee !== "all") {
    activeFilters.push({ key: "assignee", label: filterAssignee === "mine" ? "Me" : "Unassigned", clear: () => onFilterAssignee("all") });
  }
  if (filterChannel !== "all") {
    const ch = channels.find((c) => c.id === filterChannel);
    activeFilters.push({ key: "channel", label: ch?.display_name ?? "Channel", clear: () => onFilterChannel("all") });
  }
  const clearFilters = () => {
    onFilterAssignee("all");
    onFilterChannel("all");
  };

  return (
    <div className="flex flex-col h-full">
      {/* Header: title, status switch, search + Filter, then chips only when a filter is on */}
      <div className="flex flex-col gap-3 border-b px-4 pt-4 pb-3">
        <h2 className="m-0 text-[16px] font-semibold leading-6 text-ds-ink">Inbox</h2>

        <ViewSwitch
          aria-label="Status"
          value={filterStatus}
          onValueChange={(v) => onFilterStatus(v as "open" | "closed" | "all")}
          className="w-full [&>*]:flex-1"
          items={[
            {
              value: "open",
              label: (
                <>
                  Open
                  {openCount > 0 && (
                    <span data-testid="open-count" className="rounded-[4px] bg-ds-hover px-[5px] text-[11px] leading-4 font-medium text-ds-muted tabular-nums">
                      {openCount}
                    </span>
                  )}
                </>
              ),
            },
            { value: "closed", label: "Closed" },
            { value: "all", label: "All" },
          ]}
        />

        <div className="flex gap-2">
          <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-[8px] border border-ds-border px-2.5 focus-within:border-ds-muted">
            <MagnifyingGlassIcon aria-hidden className="size-3.5 shrink-0 text-ds-muted" />
            <input
              ref={searchRef}
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              aria-label="Search conversations"
              placeholder="Search"
              className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-ds-muted [&::-webkit-search-cancel-button]:hidden"
            />
            <kbd aria-hidden className="rounded-[4px] border border-ds-border px-1 text-[11px] leading-4 text-ds-muted">/</kbd>
          </label>
          <InboxFilterMenu
            assignee={filterAssignee}
            onAssignee={onFilterAssignee}
            channels={channels.map((ch) => ({ id: ch.id, label: ch.display_name }))}
            channel={filterChannel}
            onChannel={onFilterChannel}
            onClearAll={clearFilters}
            activeCount={activeFilters.length}
          />
        </div>

        {activeFilters.length > 0 && (
          <div data-testid="filter-chips" className="flex flex-wrap items-center gap-1.5">
            {activeFilters.map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={f.clear}
                aria-label={`Remove filter ${f.label}`}
                className="group flex items-center gap-1 rounded-[6px] bg-ds-hover py-[3px] pr-1.5 pl-2 text-[12px] font-medium text-ds-ink"
              >
                {f.label}
                <XIcon aria-hidden className="size-3 text-ds-muted group-hover:text-ds-ink" />
              </button>
            ))}
            <button type="button" onClick={clearFilters} className="ml-auto text-[12px] text-ds-muted hover:text-ds-ink">
              Clear all
            </button>
          </div>
        )}
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-muted-foreground text-sm gap-1 py-8">
            <ChatTextIcon className="w-6 h-6 opacity-30" />
            <p>No conversations</p>
          </div>
        ) : (
          sections.map((sec) => (
            <section key={sec.key} aria-label={sec.title ?? undefined}>
              {sec.title && (
                <div className="sticky top-0 z-[1] flex items-center gap-1.5 bg-ds-surface px-3 pt-3 pb-1.5 text-[12px] font-medium text-ds-muted" data-group-heading>
                  {sec.title}
                  <span className="rounded-[4px] bg-ds-hover px-[5px] text-[11px] leading-4 tabular-nums">{sec.rows.length}</span>
                </div>
              )}
              {sec.rows.map((conv) => {
            const id = conv.id as string;
            const displayName = (conv.contact_display_name as string | null) || (conv.contact_phone as string | null) || "Unknown";
            const preview = conv.last_message_preview as string | null;
            const ts = conv.last_message_at as string | null;
            const unread = (conv.unread_count as number | null) ?? 0;
            const provider = conv.provider as string;
            const isLinked = !!conv.lead_id;
            // Website chats must be accepted: show whether this one is waiting, mine, or someone else's.
            const claimOwner = requiresClaim(provider)
              ? ownerOf({ assignee_type: conv.assignee_type as string | null, assigned_to_user_id: conv.assigned_to_user_id as string | null })
              : undefined;
            const needsHuman = readNeedsHuman(conv.meta) !== null;
            const aiReplying = (conv.ai_autonomy as string | null) === "autonomous";
            const claimChip =
              claimOwner === undefined ? null
              : claimOwner === null && needsHuman ? { text: "Needs a human", cls: "bg-red-100 text-red-800" }
              : claimOwner === null && aiReplying ? { text: "AI replying", cls: "bg-blue-100 text-blue-800" }
              : claimOwner === null ? { text: "Waiting to accept", cls: "bg-amber-100 text-amber-800" }
              : claimOwner === currentUserId ? { text: "You're handling", cls: "bg-green-100 text-green-800" }
              : { text: `${ownerNames?.[claimOwner] ?? "A teammate"} handling`, cls: "bg-muted text-muted-foreground" };

            return (
              <button
                key={id}
                onClick={() => onSelect(id)}
                className={cn(
                  "w-full text-left px-3 py-3 border-b hover:bg-muted/50 transition-colors flex gap-2",
                  selectedId === id && "bg-muted"
                )}
              >
                {/* Avatar */}
                <div className="w-8 h-8 rounded-full bg-gray-100 flex items-center justify-center shrink-0 mt-0.5">
                  <UserIcon className="w-4 h-4 text-gray-400" />
                </div>

                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-1">
                    <span className="text-sm font-medium truncate">{displayName}</span>
                    <span className="text-xs text-muted-foreground shrink-0">{formatRelative(ts)}</span>
                  </div>
                  <div className="flex items-center gap-1 mt-0.5">
                    <span className="text-xs text-muted-foreground truncate flex-1">
                      {preview ?? "No messages yet"}
                    </span>
                    {unread > 0 && (
                      <Badge className="text-xs h-4 rounded-full px-1 shrink-0 bg-primary text-primary-foreground">
                        {unread}
                      </Badge>
                    )}
                  </div>
                  <div className="flex items-center gap-1 mt-0.5">
                    <span className="text-xs text-muted-foreground/70 bg-muted px-1 rounded">
                      {providerLabel(provider)}
                    </span>
                    {claimChip && (
                      <span className={cn("text-xs px-1.5 rounded-full font-medium", claimChip.cls)} data-claim-chip>
                        {claimChip.text}
                      </span>
                    )}
                    {isLinked && (
                      <span title="Linked to lead">
                        <PhoneIcon className="w-3 h-3 text-green-600" />
                      </span>
                    )}
                  </div>
                </div>
              </button>
            );
              })}
            </section>
          ))
        )}
      </div>
    </div>
  );
}
