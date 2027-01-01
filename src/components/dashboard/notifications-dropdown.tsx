"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { playDing } from "@/lib/ui/ding";
import { BellIcon, ChecksIcon, GearIcon, XIcon } from "@/components/icons";
import {
  NotificationList,
  NotificationEmptyState,
  NotificationSkeleton,
  type Notification,
} from "./notification-card";
import { NotificationStack } from "./notification-stack";
import { useNotificationStack } from "./use-notification-stack";

// The panel is a quick look at the latest notifications; everything older lives on /notifications.
const PANEL_LIMIT = 30;
// shortcut: polling, so a mention can take up to ~15s to arrive; true realtime needs a DB/realtime change.
const POLL_MS = 15_000;

/**
 * Education tenants (EDGEX-285): new notifications also show as cards in `slot` (floating over the page, under the header), with a sound.
 * Everyone else passes nothing and keeps the bell exactly as it was (a dot, and the mention toast + ding).
 */
export interface NotificationStackConfig {
  slot: HTMLElement | null;
  tenantId: string;
  userId: string;
}

// Mounted only for education, so the other industries never touch the stack's hooks.
function StackLayer({
  stack,
  list,
  panelOpen,
  bellRef,
  onOpen,
}: {
  stack: NotificationStackConfig;
  list: Notification[] | null;
  panelOpen: boolean;
  bellRef: React.RefObject<HTMLButtonElement | null>;
  onOpen: (n: Notification) => void;
}) {
  const { shown, close, done } = useNotificationStack({ list, panelOpen, tenantId: stack.tenantId, userId: stack.userId });
  if (!stack.slot) return null;
  return createPortal(
    <NotificationStack
      cards={shown}
      bellRef={bellRef}
      onOpen={(n) => {
        done(n.id);
        onOpen(n);
      }}
      onClose={(n) => close(n.id)}
    />,
    stack.slot,
  );
}

export function NotificationsDropdown({ stack }: { stack?: NotificationStackConfig } = {}) {
  const router = useRouter();
  const [isOpen, setIsOpen] = useState(false);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [markingAllRead, setMarkingAllRead] = useState(false);
  const [tab, setTab] = useState<"all" | "unread">("all");
  const [loaded, setLoaded] = useState(false);
  const bellRef = useRef<HTMLButtonElement>(null);
  const stackRef = useRef(stack);
  stackRef.current = stack;

  const tabRef = useRef(tab);
  tabRef.current = tab;
  const inflightRef = useRef(false);
  // New-mention alert: the first load sets the baseline (newest created_at), so old mentions never ding.
  const baselineRef = useRef<string | null>(null);
  const alertedRef = useRef(new Set<string>());
  const routerRef = useRef(router);
  routerRef.current = router;

  // shortcut: every open tab dings, and the sound only plays after the person has clicked the page once
  // (browser rule); fine for now, a cross-tab "leader" would fix the first if it annoys people.
  const alertNewMentions = useCallback((list: Notification[]) => {
    if (stackRef.current) return; // the cards (and their sound) cover every type, mentions included
    if (baselineRef.current === null) {
      baselineRef.current = list.reduce((max, n) => (n.created_at > max ? n.created_at : max), "");
      return;
    }
    const baseline = baselineRef.current;
    for (const n of list) {
      if (n.type !== "note.mention" || n.read_at || n.created_at <= baseline || alertedRef.current.has(n.id)) continue;
      alertedRef.current.add(n.id);
      playDing();
      toast.info(n.title, {
        description: n.message,
        action: n.link ? { label: "View note", onClick: () => routerRef.current.push(n.link!) } : undefined,
      });
    }
  }, []);

  const fetchNotifications = useCallback(async () => {
    if (inflightRef.current) return;
    inflightRef.current = true;
    const forTab = tabRef.current;
    try {
      const res = await fetch(
        `/api/v1/notifications?limit=${PANEL_LIMIT}${forTab === "unread" ? "&unread=true" : ""}`,
      );
      if (!res.ok) return;
      if (forTab !== tabRef.current) return; // tab changed while the request was in flight

      const json = await res.json();
      const list: Notification[] = json.data?.notifications || [];
      alertNewMentions(list);
      setNotifications(list);
      setUnreadCount(json.data?.unread_count || 0);
      setLoaded(true);
    } catch (error) {
      console.error("Failed to fetch notifications:", error);
    } finally {
      inflightRef.current = false;
    }
  }, [alertNewMentions]);

  // Unread count for the bell badge, even while the panel is closed.
  useEffect(() => {
    fetchNotifications();
  }, [fetchNotifications]);

  // Opening the panel or switching tab reloads that tab's newest notifications.
  useEffect(() => {
    if (!isOpen) return;
    setLoading(true);
    setNotifications([]);
    inflightRef.current = false;
    fetchNotifications().finally(() => setLoading(false));
  }, [isOpen, tab, fetchNotifications]);

  // Poll for new notifications, and check again whenever the window gets focus.
  useEffect(() => {
    const interval = setInterval(fetchNotifications, POLL_MS);
    window.addEventListener("focus", fetchNotifications);
    return () => {
      clearInterval(interval);
      window.removeEventListener("focus", fetchNotifications);
    };
  }, [fetchNotifications]);

  // Esc closes the panel
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setIsOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [isOpen]);

  const markAsRead = async (id: string) => {
    try {
      await fetch(`/api/v1/notifications/${id}/read`, { method: "POST" });
      setNotifications((prev) =>
        tab === "unread"
          ? prev.filter((n) => n.id !== id)
          : prev.map((n) => (n.id === id ? { ...n, read_at: new Date().toISOString() } : n))
      );
      setUnreadCount((prev) => Math.max(0, prev - 1));
    } catch (error) {
      console.error("Failed to mark notification as read:", error);
    }
  };

  const markAllAsRead = async () => {
    setMarkingAllRead(true);
    try {
      await fetch("/api/v1/notifications/read-all", { method: "POST" });
      setNotifications((prev) =>
        tab === "unread"
          ? []
          : prev.map((n) => ({ ...n, read_at: n.read_at || new Date().toISOString() }))
      );
      setUnreadCount(0);
    } catch (error) {
      console.error("Failed to mark all as read:", error);
    } finally {
      setMarkingAllRead(false);
    }
  };

  const handleOpen = async (notification: Notification) => {
    if (!notification.read_at) {
      await markAsRead(notification.id);
    }

    if (notification.link) {
      router.push(notification.link);
      setIsOpen(false);
    }
  };

  return (
    <div className="relative">
      {stack && <StackLayer stack={stack} list={loaded ? notifications : null} panelOpen={isOpen} bellRef={bellRef} onOpen={handleOpen} />}
      {/* Bell Button — 30px square; unread = a small ink dot, no number (EDGEX-86 §5) */}
      <button
        ref={bellRef}
        type="button"
        onClick={() => setIsOpen(!isOpen)}
        aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : "Notifications"}
        className="relative inline-grid h-[30px] w-[30px] place-items-center rounded-ds-sm border border-ds-border bg-ds-surface text-ds-muted outline-none transition-colors hover:bg-ds-hover hover:text-ds-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-accent"
      >
        <BellIcon size={18} weight="regular" aria-hidden />
        {unreadCount > 0 && (
          <span className="absolute right-[6px] top-[6px] size-[7px] rounded-full border-[1.5px] border-ds-surface bg-ds-ink" />
        )}
      </button>

      {isOpen && (
        <>
          {/* Backdrop */}
          <div className="fixed inset-0 z-40 bg-black/20" onClick={() => setIsOpen(false)} />

          {/* Right-side panel — full height, slides over the page content */}
          <aside
            role="dialog"
            aria-label="Notifications"
            className="fixed right-0 top-0 z-50 flex h-full w-full flex-col sm:w-[400px] bg-white shadow-2xl border-l border-gray-200 animate-in slide-in-from-right duration-200"
          >
            {/* Header — title (left), settings gear + close (right) */}
            <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100">
              <div className="flex items-center gap-2.5">
                <BellIcon className="w-[18px] h-[18px] text-gray-900" />
                <h3 className="text-[15px] font-semibold text-gray-900">Notifications</h3>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  title="Notification settings (coming soon)"
                  className="p-1.5 rounded-lg text-gray-400 hover:text-gray-600 hover:bg-gray-100 transition-colors"
                >
                  <GearIcon className="w-[18px] h-[18px]" />
                </button>
                <button
                  type="button"
                  title="Close"
                  aria-label="Close notifications"
                  onClick={() => setIsOpen(false)}
                  className="p-1.5 rounded-lg text-gray-500 hover:text-gray-900 hover:bg-gray-100 transition-colors"
                >
                  <XIcon className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Underline tabs (Unread / All) + Mark all as read */}
            <div className="flex items-end justify-between gap-2 border-b border-gray-200 px-4">
              <div className="flex items-center gap-6">
                {(["unread", "all"] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => setTab(t)}
                    className={`-mb-px border-b-2 py-2.5 text-sm font-medium transition-colors ${
                      tab === t
                        ? "border-gray-900 text-gray-900"
                        : "border-transparent text-gray-500 hover:text-gray-900"
                    }`}
                  >
                    {t === "all" ? "All" : `Unread (${unreadCount.toLocaleString()})`}
                  </button>
                ))}
              </div>
              {unreadCount > 0 && (
                <button
                  onClick={markAllAsRead}
                  disabled={markingAllRead}
                  className="mb-2 flex items-center gap-1.5 rounded-md px-2 py-1 text-sm font-medium text-gray-600 transition-colors hover:bg-gray-100 hover:text-gray-900 disabled:opacity-50"
                >
                  <ChecksIcon className="h-4 w-4" />
                  Mark all as read
                </button>
              )}
            </div>

            {/* Latest notifications (capped) */}
            <div className="flex-1 overflow-y-auto">
              {loading ? (
                <NotificationSkeleton />
              ) : notifications.length === 0 ? (
                <NotificationEmptyState unreadTab={tab === "unread"} />
              ) : (
                <NotificationList
                  notifications={notifications}
                  onOpen={handleOpen}
                  onMarkRead={markAsRead}
                  stickyHeaders
                />
              )}
            </div>

            {/* Footer — always points at the full page */}
            <div className="border-t border-gray-200 bg-white px-4 py-2.5 text-center">
              <Link
                href="/notifications"
                onClick={() => setIsOpen(false)}
                className="text-sm font-medium text-blue-600 hover:underline"
              >
                View all notifications →
              </Link>
            </div>
          </aside>
        </>
      )}
    </div>
  );
}
