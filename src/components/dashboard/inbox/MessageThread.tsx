"use client";

import { splitMarkdownLinks } from "@/lib/inbox/markdown-links";
import { useState, useRef, useEffect, useLayoutEffect, useMemo } from "react";
import {
  PaperPlaneTiltIcon,
  RobotIcon,
  ChecksIcon,
  ClockIcon,
  WarningCircleIcon,
  ThumbsUpIcon,
  PaperclipIcon,
  DownloadIcon,
  FileTextIcon,
  XIcon,
} from "@/components/icons";
import { Button } from "@/components/ui/button";
import { StatusDot } from "@/components/ui/status-dot";
import { TemplatePicker, type TemplatePick } from "./TemplatePicker";
import { QuickReplyPicker } from "./QuickReplyPicker";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { providerLabel } from "@/lib/inbox/provider-label";
import { ownerOf, rowMustAccept } from "@/lib/inbox/claim-rules";
import { formatDateTime, formatTime } from "@/lib/date";
import { displayStoredError, isRetryableStoredError } from "@/lib/inbox/meta-errors";

type ConversationRow = Record<string, unknown>;
type MessageRow = Record<string, unknown>;

interface Attachment {
  type: "image" | "document" | "audio" | "video" | "sticker";
  provider_media_id: string;
  bucket?: string;
  path?: string;
  filename: string | null;
  mime_type: string | null;
  size?: number;
  error?: string;
  /** The server withheld the path: this viewer may not open files. */
  hidden?: boolean;
}

interface MessageThreadProps {
  conversation: ConversationRow;
  messages: MessageRow[];
  loading: boolean;
  /** More (older) messages exist on the server than are loaded. */
  hasOlder?: boolean;
  loadingOlder?: boolean;
  onLoadOlder?: () => void;
  currentUserId: string;
  userRole: string;
  /** Resolves false when nothing was sent: the typed text is given back. */
  onSend: (content: string, approveDraftId?: string, files?: File[]) => Promise<boolean | void>;
  /** Re-send a failed WhatsApp text message. */
  onRetry?: (messageId: string) => Promise<void>;
  onApproveDraft: (draftId: string) => Promise<void>;
  /** Website chats only (they must be accepted before anyone can reply). Other channels never use these. */
  ownerName?: string | null;
  onAccept?: () => Promise<void>;
  onTakeOver?: () => Promise<void>;
  onHandover?: () => void;
  /** WhatsApp: send an approved template (the 24 h window banner's button). Resolves true when sent. */
  onSendTemplate?: (pick: TemplatePick) => Promise<boolean>;
}

function formatSize(bytes?: number): string {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// Fetches a short-lived signed URL on demand — never embedded in the server-rendered
// thread payload, where it would leak into page source and outlive the view
// (docs/INBOX-ATTACHMENTS-BRIEF.md §3b).
function AttachmentView({ conversationId, messageId, attachment }: { conversationId: string; messageId: string; attachment: Attachment }) {
  const [url, setUrl] = useState<string | null>(null);
  const [loadingUrl, setLoadingUrl] = useState(false);

  if (attachment.error) {
    return (
      <div className="flex items-center gap-1.5 text-xs text-destructive bg-destructive/10 rounded-lg px-2 py-1.5">
        <WarningCircleIcon className="w-3.5 h-3.5 shrink-0" />
        <span>
          {attachment.error === "not sent" ? "File not sent" : "Attachment failed to load"}
          {attachment.filename ? `: ${attachment.filename}` : ""}
        </span>
      </div>
    );
  }

  if (attachment.hidden) {
    return (
      <div className="flex items-center gap-2 rounded-lg border px-3 py-2 text-xs text-muted-foreground max-w-[220px]">
        <FileTextIcon className="w-4 h-4 shrink-0" />
        <span className="truncate">File hidden{attachment.filename ? `: ${attachment.filename}` : ""}</span>
      </div>
    );
  }

  const fetchUrl = async (): Promise<string | null> => {
    if (url) return url;
    setLoadingUrl(true);
    try {
      const res = await fetch(
        `/api/v1/inbox/conversations/${conversationId}/attachments/signed-url?messageId=${messageId}&path=${encodeURIComponent(attachment.path ?? "")}`
      );
      if (!res.ok) return null;
      const json = (await res.json()) as { data: { url: string } };
      setUrl(json.data.url);
      return json.data.url;
    } finally {
      setLoadingUrl(false);
    }
  };

  if (attachment.type === "image") {
    return (
      <button
        type="button"
        className="block rounded-lg overflow-hidden border max-w-[220px]"
        onClick={async () => {
          const u = await fetchUrl();
          if (u) window.open(u, "_blank", "noopener,noreferrer");
        }}
      >
        {url ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={url} alt={attachment.filename ?? "image"} className="block w-full h-auto" />
        ) : (
          <ImagePreviewLoader onVisible={fetchUrl} loading={loadingUrl} />
        )}
      </button>
    );
  }

  return (
    <button
      type="button"
      className="flex items-center gap-2 rounded-lg border px-3 py-2 text-xs max-w-[220px] hover:bg-muted/50"
      onClick={async () => {
        const u = await fetchUrl();
        if (u) window.open(u, "_blank", "noopener,noreferrer");
      }}
    >
      <FileTextIcon className="w-4 h-4 shrink-0 text-muted-foreground" />
      <span className="flex-1 truncate text-left">{attachment.filename ?? attachment.type}</span>
      <span className="text-muted-foreground shrink-0">{formatSize(attachment.size)}</span>
      {loadingUrl ? <ClockIcon className="w-3 h-3 shrink-0 animate-pulse" /> : <DownloadIcon className="w-3 h-3 shrink-0" />}
    </button>
  );
}

// Lazily resolves the signed URL for an image on first render (click-to-open still
// works before it resolves) so an inline preview doesn't need a manual click first.
function ImagePreviewLoader({ onVisible, loading }: { onVisible: () => void; loading: boolean }) {
  useEffect(() => {
    onVisible();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="w-full h-32 flex items-center justify-center bg-muted text-muted-foreground text-xs">
      {loading ? "Loading image…" : "Image"}
    </div>
  );
}

function statusIcon(status: string) {
  if (status === "sent" || status === "delivered" || status === "read") {
    return <ChecksIcon className="w-3 h-3 text-blue-500" />;
  }
  if (status === "queued") return <ClockIcon className="w-3 h-3 text-muted-foreground" />;
  if (status === "failed") return <WarningCircleIcon className="w-3 h-3 text-destructive" />;
  return null;
}

const WINDOW_MS = 24 * 3600 * 1000;

/** When the student last wrote (ms). `undefined` = unknown (older pages not loaded, so don't guess); `null` = never. */
function latestInboundAt(messages: MessageRow[], conversation: ConversationRow, hasOlder: boolean): number | null | undefined {
  const times = messages
    .filter((m) => m.direction === "inbound")
    .map((m) => (m.provider_timestamp ?? m.created_at) as string);
  // The loaded rows are the newest ones, so a loaded inbound IS the latest. None loaded but older pages exist: don't
  // guess (the server still checks on send).
  if (times.length === 0 && hasOlder) return undefined;
  if (conversation.last_message_direction === "inbound") times.push(conversation.last_message_at as string);
  let latest: number | null = null;
  for (const v of times) {
    const t = new Date(v).getTime();
    if (!Number.isNaN(t) && (latest === null || t > latest)) latest = t;
  }
  return latest;
}

/** WhatsApp's 24-hour reply window: null while open (or unknown), else why it's closed. */
function windowClosedNotice(messages: MessageRow[], conversation: ConversationRow, now: number, hasOlder: boolean): string | null {
  const latest = latestInboundAt(messages, conversation, hasOlder);
  if (latest === undefined) return null;
  const open = latest !== null && now - latest <= WINDOW_MS;
  // Never lock the composer on a guess: a long chat may hold a newer inbound we haven't loaded (the server still checks).
  if (open) return null;
  if (latest === null) {
    return "The student hasn't messaged yet. WhatsApp only allows approved templates to start a chat.";
  }
  return `The 24-hour reply window closed on ${formatDateTime(new Date(latest + WINDOW_MS))}. WhatsApp only allows approved templates now. Send an approved template to restart the chat.`;
}

/** EDGEX-286: "18 h left to reply" while the window is open; null when closed or unknown (same rule as the banner). */
function windowTimeLeft(messages: MessageRow[], conversation: ConversationRow, now: number, hasOlder: boolean) {
  const latest = latestInboundAt(messages, conversation, hasOlder);
  if (latest === undefined || latest === null || now - latest > WINDOW_MS) return null;
  const closesAt = latest + WINDOW_MS;
  const left = closesAt - now;
  const hours = Math.floor(left / 3600000);
  const text = hours >= 1 ? `${hours} h left to reply` : `${Math.max(1, Math.floor(left / 60000))} min left to reply`;
  return { text, warn: left <= 3 * 3600000, title: `Normal replies allowed until ${formatDateTime(new Date(closesAt))}` };
}

export function MessageThread({
  conversation,
  messages,
  loading,
  hasOlder = false,
  loadingOlder = false,
  onLoadOlder,
  currentUserId,
  userRole,
  onSend,
  onRetry,
  onApproveDraft,
  ownerName,
  onAccept,
  onTakeOver,
  onHandover,
  onSendTemplate,
}: MessageThreadProps) {
  const conversationId = conversation.id as string;
  // What the person has typed / attached belongs to the chat it was typed in. A background refresh never touches it,
  // and switching chats can't send it to the wrong one.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [filesByChat, setFilesByChat] = useState<Record<string, File[]>>({});
  const draft = drafts[conversationId] ?? "";
  const pendingFiles = filesByChat[conversationId] ?? [];
  const setDraft = (v: string) => setDrafts((p) => ({ ...p, [conversationId]: v }));
  const setPendingFiles = (u: File[] | ((prev: File[]) => File[])) =>
    setFilesByChat((p) => {
      const cur = p[conversationId] ?? [];
      return { ...p, [conversationId]: typeof u === "function" ? u(cur) : u };
    });
  const [sending, setSending] = useState(false);
  const [retrying, setRetrying] = useState<string | null>(null);
  // Re-checked each minute so the banner appears when the window closes while the chat is open.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const isWhatsApp = conversation.provider === "whatsapp";
  const windowNotice = useMemo(
    () => (isWhatsApp && !loading ? windowClosedNotice(messages, conversation, now, hasOlder) : null),
    [isWhatsApp, loading, messages, conversation, now, hasOlder]
  );
  const timeLeft = useMemo(
    () => (isWhatsApp && !loading ? windowTimeLeft(messages, conversation, now, hasOlder) : null),
    [isWhatsApp, loading, messages, conversation, now, hasOlder]
  );
  // EDGEX-287: put a quick reply into the draft at the cursor (never sends), but only in the chat it was opened in.
  const insertQuickReply = (text: string, forChat: string) => {
    if (forChat !== conversationId) return;
    const el = textareaRef.current;
    const start = el?.selectionStart ?? draft.length;
    const end = el?.selectionEnd ?? draft.length;
    setDraft(draft.slice(0, start) + text + draft.slice(end));
    const caret = start + text.length;
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(caret, caret);
    });
  };
  const [claiming, setClaiming] = useState(false);
  const [templateOpen, setTemplateOpen] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // Scrolling: follow new messages only while the person is already at the bottom; otherwise offer a chip.
  const nearBottom = useRef(true);
  const lastId = useRef<unknown>(undefined);
  // Set when "Load older" is clicked: distance from the bottom, put back once the older rows are on top.
  const keepFromBottom = useRef<{ chat: string; fromBottom: number } | null>(null);
  const lastChat = useRef(conversationId);
  const [unseen, setUnseen] = useState(0);

  const displayName = (conversation.contact_display_name as string | null)
    ?? (conversation.contact_phone as string | null)
    ?? "Unknown";

  // Website chats must be accepted: "open" = a channel that doesn't need it (unchanged), "waiting" = nobody has it,
  // "mine" = I accepted it, "locked" = someone else did (I can read, not reply).
  const needsClaim = rowMustAccept(conversation);
  const owner = ownerOf({
    assignee_type: conversation.assignee_type as string | null,
    assigned_to_user_id: conversation.assigned_to_user_id as string | null,
  });
  const mode: "open" | "waiting" | "mine" | "locked" = !needsClaim ? "open" : !owner ? "waiting" : owner === currentUserId ? "mine" : "locked";
  const canReplyHere = mode === "open" || mode === "mine";
  const isAdmin = userRole === "owner" || userRole === "admin";
  const ownerLabel = ownerName || "A teammate";

  const run = async (action?: () => Promise<void>) => {
    if (!action || claiming) return;
    setClaiming(true);
    try {
      await action();
    } finally {
      setClaiming(false);
    }
  };

  const scrollToBottom = (smooth: boolean) => {
    bottomRef.current?.scrollIntoView?.({ behavior: smooth ? "smooth" : "auto" });
    nearBottom.current = true;
    setUnseen(0);
  };

  const onScroll = () => {
    const el = scrollerRef.current;
    if (!el) return;
    nearBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (nearBottom.current) setUnseen(0);
  };

  const loadOlder = () => {
    const el = scrollerRef.current;
    if (el) keepFromBottom.current = { chat: conversationId, fromBottom: el.scrollHeight - el.scrollTop };
    onLoadOlder?.();
  };

  // Older rows went on top: keep the same message in view (runs before paint, so nothing jumps).
  const firstId = messages[0]?.id;
  useLayoutEffect(() => {
    const keep = keepFromBottom.current;
    const el = scrollerRef.current;
    if (!keep || !el) return;
    keepFromBottom.current = null;
    if (keep.chat === conversationId) el.scrollTop = el.scrollHeight - keep.fromBottom;
  }, [firstId, conversationId]);

  useEffect(() => {
    const prevLast = lastId.current;
    const switched = lastChat.current !== conversationId;
    const last = messages[messages.length - 1]?.id;
    lastId.current = last;
    lastChat.current = conversationId;
    if (switched || prevLast === undefined) {
      scrollToBottom(false); // a chat just opened: start at the latest message
    } else if (last === prevLast) {
      // nothing new at the end (older rows loaded on top, or a row updated): leave the scroll and the chip alone
    } else if (nearBottom.current) {
      scrollToBottom(true);
    } else {
      const at = messages.findIndex((m) => m.id === prevLast);
      setUnseen((n) => n + (at < 0 ? 1 : messages.length - 1 - at));
    }
  }, [messages, conversationId]);

  const handleSend = async () => {
    const content = draft.trim();
    if ((!content && pendingFiles.length === 0) || sending || windowNotice) return;
    setSending(true);
    setDraft("");
    const files = pendingFiles;
    setPendingFiles([]);
    nearBottom.current = true; // the person's own message should always be in view
    try {
      const sent = await onSend(content, undefined, files.length > 0 ? files : undefined);
      // Not sent: give the typed text back (unless they've already typed something new).
      if (sent === false && content) setDrafts((p) => (p[conversationId] ? p : { ...p, [conversationId]: content }));
    } finally {
      setSending(false);
      textareaRef.current?.focus();
    }
  };

  const handleFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    if (files.length > 0) setPendingFiles((prev) => [...prev, ...files]);
    e.target.value = "";
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  return (
    <div className="flex flex-col h-full">
      {/* Thread header */}
      <div className="px-4 py-3 border-b flex items-center gap-2 shrink-0">
        <div className="flex-1 min-w-0">
          <p className="font-semibold text-sm truncate">{displayName}</p>
          <p className="text-xs text-muted-foreground">
            {providerLabel(conversation.provider as string)}
            {/* A Chatwoot contact id means nothing to a counselor; other providers show the phone/ID. */}
            {/* A BSUID (no phone) is not a number; show nothing instead of it (EDGEX-276). */}
            {conversation.provider !== "chatwoot" && !!conversation.contact_phone && <> · {conversation.contact_phone as string}</>}
          </p>
        </div>
        {timeLeft && (
          <StatusDot tone={timeLeft.warn ? "warning" : "neutral"} title={timeLeft.title} data-reply-timer>
            {timeLeft.text}
          </StatusDot>
        )}
        {mode === "waiting" && (isWhatsApp && conversation.ai_autonomy === "autonomous" ? (
          <span className="text-xs font-medium rounded-full px-2 py-0.5 bg-blue-100 text-blue-800" data-ai-replying>AI is replying</span>
        ) : (
          <span className="text-xs font-medium rounded-full px-2 py-0.5 bg-amber-100 text-amber-800">Waiting to accept</span>
        ))}
        {mode === "mine" && (
          <>
            <span className="text-xs font-medium rounded-full px-2 py-0.5 bg-green-100 text-green-800">You&apos;re handling</span>
            <Button type="button" variant="outline" size="sm" onClick={onHandover}>Hand over</Button>
          </>
        )}
        {mode === "locked" && (
          <span className="text-xs font-medium rounded-full px-2 py-0.5 bg-muted text-muted-foreground">{ownerLabel} handling</span>
        )}
      </div>

      {/* Messages */}
      <div className="relative flex-1 min-h-0">
      <div ref={scrollerRef} onScroll={onScroll} className="h-full overflow-y-auto px-4 py-3 flex flex-col gap-2">
        {hasOlder && messages.length > 0 && (
          <div className="flex justify-center">
            <Button type="button" variant="ghost" size="sm" onClick={loadOlder} disabled={loadingOlder}>
              {loadingOlder ? "Loading…" : "Load older messages"}
            </Button>
          </div>
        )}
        {loading && messages.length === 0 ? (
          <div className="flex items-center justify-center py-8 text-muted-foreground text-sm">
            Loading…
          </div>
        ) : messages.length === 0 ? (
          <div className="flex items-center justify-center py-8 text-muted-foreground text-sm">
            No messages yet
          </div>
        ) : (
          messages.map((msg) => {
            const id = msg.id as string;
            const direction = msg.direction as string;
            const authorType = msg.author_type as string;
            const content = msg.content_text as string | null;
            const attachments = (msg.attachments ?? []) as Attachment[];
            const status = msg.status as string;
            const ts = (msg.provider_timestamp ?? msg.created_at) as string;
            const isDraft = status === "draft";
            const isOutbound = direction === "outbound";
            const isAi = authorType === "ai_agent";
            // An automatic WhatsApp message the student got (the server decides: message-shape.ts).
            const isAutomatic = msg.is_automatic === true;

            // A grey team-only line ("Manish accepted this chat"). Never shown to the visitor.
            if (authorType === "system" && !isAutomatic) {
              return (
                <div key={id} className="self-center flex items-center gap-2 text-xs text-muted-foreground my-1 text-center" data-system-note>
                  <span className="h-px w-6 bg-border" />
                  <span>{content}</span>
                  <span className="h-px w-6 bg-border" />
                </div>
              );
            }

            return (
              <div
                key={id}
                className={cn(
                  "flex flex-col gap-0.5 max-w-[75%]",
                  isOutbound ? "self-end items-end" : "self-start items-start"
                )}
              >
                {isAi && (
                  <div className="flex items-center gap-1 text-xs text-muted-foreground mb-0.5">
                    <RobotIcon className="w-3 h-3" />
                    <span data-ai-label>{isDraft ? "AI suggested" : "AI"}</span>
                  </div>
                )}
                {isAutomatic && <div className="text-xs text-muted-foreground mb-0.5" data-automatic-label>Automatic message</div>}
                {attachments.length > 0 && (
                  <div className="flex flex-col gap-1.5">
                    {attachments.map((att, i) => (
                      <AttachmentView key={`${id}-att-${i}`} conversationId={conversationId} messageId={id} attachment={att} />
                    ))}
                  </div>
                )}
                {content && (
                  <div
                    className={cn(
                      "px-3 py-2 rounded-2xl text-sm",
                      // An AI answer on WhatsApp has lines (the website's sentences, then the link): show it as the student got it.
                      isWhatsApp && isAi && "whitespace-pre-wrap break-words",
                      isOutbound
                        ? isDraft
                          ? "bg-amber-50 border border-amber-200 text-amber-900"
                          : "bg-primary text-primary-foreground"
                        : "bg-muted text-foreground"
                    )}
                  >
                    {isAi ? (
                      splitMarkdownLinks(content).map((part, i) =>
                        part.url ? (
                          <a key={i} href={part.url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-2">
                            {part.text}
                          </a>
                        ) : (
                          part.text
                        )
                      )
                    ) : (
                      content
                    )}
                  </div>
                )}
                {!content && attachments.length === 0 && (
                  <div
                    className={cn(
                      "px-3 py-2 rounded-2xl text-sm",
                      isOutbound ? "bg-primary text-primary-foreground" : "bg-muted text-foreground"
                    )}
                  >
                    —
                  </div>
                )}
                {isOutbound && status === "failed" && typeof msg.error === "string" && msg.error && (
                  <div className="flex items-center gap-2 px-1 max-w-full" data-failed-reason>
                    <span className="text-xs text-destructive/80">{displayStoredError(msg.error)}</span>
                    {isWhatsApp && onRetry && attachments.length === 0 && isRetryableStoredError(msg.error) && (
                      <button
                        type="button"
                        className="text-xs font-medium text-primary hover:underline disabled:opacity-50 shrink-0"
                        disabled={retrying === id}
                        onClick={async () => {
                          setRetrying(id);
                          try {
                            await onRetry(id);
                          } finally {
                            setRetrying(null);
                          }
                        }}
                      >
                        {retrying === id ? "Retrying…" : "Retry"}
                      </button>
                    )}
                  </div>
                )}
                <div className="flex items-center gap-1.5 px-1">
                  <span className="text-xs text-muted-foreground">{formatTime(ts)}</span>
                  {isOutbound && !isDraft && statusIcon(status)}
                  {isDraft && canReplyHere && (
                    <button
                      onClick={() => onApproveDraft(id)}
                      className="flex items-center gap-1 text-xs text-amber-700 hover:text-amber-900 font-medium"
                      title="Approve draft"
                    >
                      <ThumbsUpIcon className="w-3 h-3" />
                      Approve
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
        <div ref={bottomRef} />
      </div>
      {unseen > 0 && (
        <button
          type="button"
          onClick={() => scrollToBottom(true)}
          className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full bg-primary text-primary-foreground text-xs font-medium px-3 py-1.5 shadow-lg"
          data-new-messages
        >
          New messages ↓
        </button>
      )}
      </div>

      {/* Composer. On a website chat nobody has accepted (or someone else has), it is replaced by what to do next. */}
      {mode === "waiting" ? (
        <div className="px-4 py-3 border-t shrink-0">
          <div className="rounded-lg bg-amber-50 text-amber-900 px-3 py-2.5 flex items-center justify-between gap-3 flex-wrap">
            <span className="text-sm font-medium">Nobody is handling this chat yet.</span>
            <Button type="button" size="sm" disabled={claiming} onClick={() => run(onAccept)}>
              ✓ Accept this chat
            </Button>
          </div>
        </div>
      ) : mode === "locked" ? (
        <div className="px-4 py-3 border-t shrink-0">
          <div className="rounded-lg bg-amber-50 text-amber-900 px-3 py-2.5 flex items-center justify-between gap-3 flex-wrap">
            <span className="text-sm">
              🔒 <span className="font-medium">{ownerLabel} is handling this chat.</span> Ask them to hand it over to reply.
            </span>
            {isAdmin && (
              <Button type="button" size="sm" variant="outline" disabled={claiming} onClick={() => run(onTakeOver)}>
                Take over
              </Button>
            )}
          </div>
          {(draft.trim() || pendingFiles.length > 0) && (
            <div className="mt-2 rounded-lg border bg-white px-3 py-2" data-unsent-draft>
              <p className="text-xs text-muted-foreground mb-1">
                Your unsent message is kept here so you can copy it{pendingFiles.length > 0 ? ` (${pendingFiles.length} attached file${pendingFiles.length > 1 ? "s" : ""} will need attaching again)` : ""}:
              </p>
              {draft.trim() && <p className="text-sm whitespace-pre-wrap break-words select-text">{draft}</p>}
            </div>
          )}
        </div>
      ) : (
      <div className="px-4 py-3 border-t shrink-0">
        {windowNotice && (
          <div className="mb-2 rounded-lg bg-muted px-3 py-2 text-sm text-muted-foreground flex items-center gap-3" data-window-closed>
            <span className="flex-1">{windowNotice}</span>
            {onSendTemplate && (
              <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={() => setTemplateOpen(true)}>
                Send a template
              </Button>
            )}
          </div>
        )}
        {pendingFiles.length > 0 && (
          <div className="flex flex-wrap gap-1.5 mb-2">
            {pendingFiles.map((f, i) => (
              <span key={`${f.name}-${i}`} className="flex items-center gap-1 text-xs bg-muted rounded-full px-2 py-1">
                <PaperclipIcon className="w-3 h-3" />
                <span className="max-w-[140px] truncate">{f.name}</span>
                <button
                  type="button"
                  onClick={() => setPendingFiles((prev) => prev.filter((_, idx) => idx !== i))}
                  className="text-muted-foreground hover:text-foreground"
                >
                  <XIcon className="w-3 h-3" />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="flex gap-2 items-end">
          <input ref={fileInputRef} type="file" multiple className="hidden" onChange={handleFilePick} />
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={() => fileInputRef.current?.click()}
            disabled={!!windowNotice}
            className="shrink-0 h-10 w-10"
            title="Attach a file"
          >
            <PaperclipIcon className="w-4 h-4" />
          </Button>
          <QuickReplyPicker conversationId={conversationId} disabled={!!windowNotice} isAdmin={isAdmin} onInsert={insertQuickReply} />
          <Textarea
            ref={textareaRef}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder="Type a message… (Enter to send, Shift+Enter for newline)"
            disabled={!!windowNotice}
            className="resize-none min-h-[60px] max-h-[160px] text-sm"
            rows={2}
          />
          <Button
            size="icon"
            onClick={handleSend}
            disabled={(!draft.trim() && pendingFiles.length === 0) || sending || !!windowNotice}
            className="shrink-0 h-10 w-10"
          >
            <PaperPlaneTiltIcon className="w-4 h-4" />
          </Button>
        </div>
      </div>
      )}
      {onSendTemplate && (
        <TemplatePicker open={templateOpen} onOpenChange={setTemplateOpen} conversationId={conversationId} onSend={onSendTemplate} />
      )}
    </div>
  );
}
