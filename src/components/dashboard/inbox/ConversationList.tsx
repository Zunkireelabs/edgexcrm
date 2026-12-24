"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChatCircleIcon, ChatTextIcon, EnvelopeSimpleIcon, FlaskIcon, GlobeIcon, InstagramLogoIcon, MagnifyingGlassIcon,
  MessengerLogoIcon, WhatsappLogoIcon, XIcon,
} from "@/components/icons";
import { StatusDot } from "@/components/ui/status-dot";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { getInitials, memberInitialsColor, memberTint } from "@/lib/ui/member-gradient";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { providerLabel } from "@/lib/inbox/provider-label";
import { ownerOf, rowMustAccept } from "@/lib/inbox/claim-rules";
import { readNeedsHuman } from "@/lib/inbox/ai-reply/config";
import { formatDate } from "@/lib/date";
import { ViewSwitch } from "@/components/ui/view-switch";
import { InboxFilterMenu } from "./InboxFilterMenu";
import { matchesSearch } from "@/lib/inbox/conversation-search";
import { groupConversations } from "@/lib/inbox/group-conversations";
import { stageDotColor } from "@/components/dashboard/leads/table/stage-color";
import { brandChannelName, visibleChannels, visibleConversations } from "@/lib/inbox/channel-display";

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
  /** Accept a waiting website chat straight from its row (rows in "Needs you" only). */
  onAccept?: (id: string) => Promise<void>;
  /** The person's role. Sandbox (test) channels and their chats show only to owners and admins. */
  userRole?: string;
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
  onAccept,
  userRole,
}: ConversationListProps) {
  // Hide test (sandbox) channels and chats from everyone but owners/admins; spell brand names right. Display only.
  const shownChannels = useMemo(
    () => visibleChannels(channels, userRole).map((ch) => ({ ...ch, label: brandChannelName(ch.display_name) })),
    [channels, userRole],
  );
  const shownConversations = useMemo(() => visibleConversations(conversations, userRole), [conversations, userRole]);

  const [query, setQuery] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  // "/" anywhere on the Inbox page jumps to search, unless the person is already typing somewhere.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      // Never reach behind an open dialog (Hand over) or popover (Filter menu).
      if (document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"], [data-radix-popper-content-wrapper]')) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.tagName === "SELECT" || t.isContentEditable)) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  const filtered = useMemo(() => {
    return shownConversations.filter((c) => {
      if (filterChannel !== "all" && c.channel_id !== filterChannel) return false;
      return matchesSearch(c, query);
    });
  }, [shownConversations, filterChannel, query]);

  // Open: grouped by what needs doing. Closed / All: one flat list, newest first (server order).
  const sections = useMemo(
    () =>
      filterStatus === "open"
        ? groupConversations(filtered, currentUserId).map((g) => ({ key: g.key as string, title: g.title as string | null, rows: g.rows }))
        : [{ key: "all", title: null as string | null, rows: filtered }],
    [filtered, filterStatus, currentUserId],
  );

  // Open conversations currently loaded (the number next to "Open").
  const openCount = useMemo(() => shownConversations.filter((c) => c.status === "open").length, [shownConversations]);

  // One chip per filter that is on. Status lives in the switch, not here.
  const activeFilters: { key: string; label: string; clear: () => void }[] = [];
  if (filterAssignee !== "all") {
    activeFilters.push({ key: "assignee", label: filterAssignee === "mine" ? "Me" : "Unassigned", clear: () => onFilterAssignee("all") });
  }
  if (filterChannel !== "all") {
    const ch = shownChannels.find((c) => c.id === filterChannel);
    activeFilters.push({ key: "channel", label: ch?.label ?? "Channel", clear: () => onFilterChannel("all") });
  }
  const isFiltering = activeFilters.length > 0 || query.trim() !== "";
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
          <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-ds-sm border border-ds-border px-2.5 focus-within:border-ds-muted">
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
            channels={shownChannels}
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
                className="group flex items-center gap-1 rounded-ds-xs bg-ds-hover py-[3px] pr-1.5 pl-2 text-[12px] font-medium text-ds-ink"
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
      <div className="flex-1 overflow-y-auto px-2 pb-3">
        {/* Masked rows can't be found by number: say so, rather than look like there's no such chat. */}
        {filtered.length === 0 && (query.match(/[0-9\u0966-\u096F]/g)?.length ?? 0) >= 3 && shownConversations.some((c) => c.contacts_hidden) && (
          <p className="px-3 pt-3 text-center text-[12px] text-ds-muted">Phone numbers are hidden. Try the student&apos;s name.</p>
        )}
        {filtered.length === 0 ? (
          isFiltering ? (
            <EmptyState
              icon={<ChatTextIcon />}
              title="No conversations here"
              line="Try another filter, or clear them."
              cta="Clear filters"
              onCta={() => {
                clearFilters();
                setQuery("");
              }}
            />
          ) : (
            <EmptyState icon={<ChatTextIcon />} title="No conversations yet" />
          )
        ) : (
          sections.map((sec) => (
            <section key={sec.key} aria-label={sec.title ?? undefined}>
              {sec.title && (
                <div className="sticky top-0 z-[1] flex items-center gap-1.5 bg-ds-surface px-2 pt-3 pb-1.5 text-[12px] font-medium text-ds-muted" data-group-heading>
                  {sec.title}
                  <span className="rounded-[4px] bg-ds-hover px-[5px] text-[11px] leading-4 tabular-nums">{sec.rows.length}</span>
                </div>
              )}
              {sec.rows.map((conv) => (
                <ConversationRowItem
                  key={conv.id as string}
                  conv={conv}
                  selected={selectedId === conv.id}
                  onSelect={onSelect}
                  currentUserId={currentUserId}
                  ownerNames={ownerNames}
                  onAccept={sec.key === "needs_you" ? onAccept : undefined}
                />
              ))}
            </section>
          ))
        )}
      </div>
    </div>
  );
}

const CHANNEL_ICONS: Record<string, { Icon: typeof GlobeIcon; cls: string }> = {
  chatwoot: { Icon: GlobeIcon, cls: "text-ds-text" },
  whatsapp: { Icon: WhatsappLogoIcon, cls: "text-green-600" },
  email: { Icon: EnvelopeSimpleIcon, cls: "text-ds-text" },
  messenger: { Icon: MessengerLogoIcon, cls: "text-blue-600" },
  instagram: { Icon: InstagramLogoIcon, cls: "text-pink-600" },
  sandbox: { Icon: FlaskIcon, cls: "text-ds-muted" },
};

/** The one tag on a row whose chat must be accepted (same words as before EDGEX-218). Other chats get none. */
function claimTag(conv: ConversationRow, currentUserId: string, ownerNames?: Record<string, string>) {
  if (!rowMustAccept(conv)) return null;
  const owner = ownerOf({ assignee_type: conv.assignee_type as string | null, assigned_to_user_id: conv.assigned_to_user_id as string | null });
  const needsHuman = readNeedsHuman(conv.meta) !== null;
  const aiReplying = (conv.ai_autonomy as string | null) === "autonomous";
  if (owner === null && needsHuman) return { text: "Needs a human", tone: "danger" as const };
  if (owner === null && aiReplying) return { text: "AI replying", tone: "ai" as const };
  if (owner === null) return { text: "Waiting to accept", tone: "warning" as const };
  if (owner === currentUserId) return { text: "You're handling", tone: "success" as const };
  return { text: `${ownerNames?.[owner] ?? "A teammate"} handling`, tone: "neutral" as const };
}

function ConversationRowItem({
  conv, selected, onSelect, currentUserId, ownerNames, onAccept,
}: {
  conv: ConversationRow; selected: boolean; onSelect: (id: string) => void; currentUserId: string; ownerNames?: Record<string, string>;
  onAccept?: (id: string) => Promise<void>;
}) {
  const [accepting, setAccepting] = useState(false);
  const id = conv.id as string;
  const name = conv.contact_display_name as string | null;
  const phone = conv.contact_phone as string | null;
  const displayName = name || phone || "Unknown";
  const preview = conv.last_message_preview as string | null;
  const ts = conv.last_message_at as string | null;
  const unread = (conv.unread_count as number | null) ?? 0;
  const provider = conv.provider as string;
  const isLinked = conv.linked === true;
  // A linked chat shows its lead's Stage (EDGEX-277); a row without lead_stage yet (e.g. just arrived) reads "Lead".
  const stage = isLinked ? (conv.lead_stage as { name: string | null; slug: string | null; color: string | null } | undefined) : undefined;
  const stageName = stage?.name ?? null;
  const tag = claimTag(conv, currentUserId, ownerNames);
  const channel = CHANNEL_ICONS[provider] ?? { Icon: ChatCircleIcon, cls: "text-ds-text" };
  // Only a chat that must be accepted and nobody owns can be accepted (the claim route enforces the same).
  const canAccept =
    !!onAccept &&
    rowMustAccept(conv) &&
    ownerOf({ assignee_type: conv.assignee_type as string | null, assigned_to_user_id: conv.assigned_to_user_id as string | null }) === null;
  const accept = async () => {
    if (!onAccept || accepting) return;
    setAccepting(true);
    try {
      await onAccept(id);
    } finally {
      setAccepting(false);
    }
  };

  return (
    <div data-conversation-row={id} className={cn("rounded-ds-sm transition-colors", selected ? "bg-ds-selected" : "hover:bg-ds-hover")}>
      <button
        type="button"
        onClick={() => onSelect(id)}
        aria-current={selected || undefined}
        className="flex w-full gap-2.5 rounded-ds-sm px-2 py-2.5 text-left outline-none focus-visible:ring-1 focus-visible:ring-ds-ghost"
      >
        {/* Avatar: initials on a soft colour (seeded by the conversation), channel icon on the corner */}
        <span className="relative size-[34px] shrink-0 self-start">
          <span
            aria-hidden
            className="flex size-[34px] items-center justify-center rounded-full text-[12px] font-semibold select-none"
            style={{ background: memberTint(id), color: memberInitialsColor(id) }}
          >
            {name ? getInitials(name) : "#"}
          </span>
          <span
            title={providerLabel(provider)}
            aria-label={providerLabel(provider)}
            role="img"
            className="absolute -right-[3px] -bottom-[3px] flex size-4 items-center justify-center rounded-full bg-ds-surface shadow-[0_0_0_1px_var(--ds-border)]"
          >
            <channel.Icon aria-hidden className={cn("size-2.5", channel.cls)} />
          </span>
        </span>

        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="flex items-center gap-2">
            <span className={cn("flex-1 truncate text-[13px] text-ds-ink", unread > 0 ? "font-semibold" : "font-medium")}>{displayName}</span>
            <span className="shrink-0 text-[12px] text-ds-faint">{formatRelative(ts)}</span>
          </span>
          <span className="flex items-center gap-2">
            <span className={cn("flex-1 truncate text-[13px]", unread > 0 ? "text-ds-text" : "text-ds-muted")}>{preview || (ts ? "Attachment" : "No messages yet")}</span>
            {unread > 0 && (
              <span data-testid="unread-count" className="flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full bg-ds-ink px-[5px] text-[11px] font-semibold text-white tabular-nums">
                {unread}
              </span>
            )}
          </span>
          {(tag || isLinked) && (
            <span className="mt-1 flex items-center gap-1.5">
              {isLinked && (
                <span
                  data-lead-stage
                  title={stageName ? `Lead · Stage: ${stageName}` : "Lead · no Stage yet"}
                  className="inline-flex min-w-0 items-center gap-1.5 text-[12px] font-medium text-ds-text"
                >
                  <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: stageName ? stageDotColor(stage) : "var(--ds-ghost)" }} />
                  <span className="truncate">{stageName ?? "Lead"}</span>
                </span>
              )}
              {tag &&
                (tag.tone === "ai" ? (
                  <Badge look="v2" variant="ai" data-claim-chip className="motion-safe:[&>svg]:animate-pulse">
                    {tag.text}
                  </Badge>
                ) : (
                  <StatusDot tone={tag.tone} data-claim-chip>
                    {tag.text}
                  </StatusDot>
                ))}
            </span>
          )}
        </span>
      </button>
      {/* A sibling of the row button (never inside it), lined up under the tag */}
      {canAccept && (
        <div className="-mt-1 pr-2 pb-2.5 pl-[52px]">
          <Button
            look="v2"
            variant="primary"
            size="sm"
            disabled={accepting}
            onClick={accept}
            aria-label={`Accept chat with ${displayName}`}
            data-row-accept
          >
            Accept
          </Button>
        </div>
      )}
    </div>
  );
}
