"use client";

// EDGEX-285: which notification cards sit under the bell (education only). Fed by the bell's own 15s poll: no second request.
// Rules (see docs/NOTIFICATION-STACK-BRIEF.md): first load = the 3 newest unread, silent; later = every NEW unread goes on top
// (cap 3) with ONE ding per poll; one card per link; ✕ closes and is remembered; an emptied stack or an opened panel means only
// notifications created after that moment may appear; read elsewhere = gone at the next poll.

import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import type { Notification } from "./notification-card";
import { CHAT_SOUND_MUTE_KEY, noteRang, playDing, recentlyRang } from "@/lib/ui/ding";

export const STACK_MAX = 3;
const CLOSED_CAP = 50;
const CHAT_TYPE = "inbox.message_received";

interface Stored {
  /** Only notifications created after this ISO time may appear (set when the stack empties or the panel opens/closes). */
  since: string | null;
  closed: string[];
}

const storageKey = (tenantId: string, userId: string) => `edgex:notif-stack:${tenantId}:${userId}`;

function load(key: string): Stored {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return { since: null, closed: [] };
    const v = JSON.parse(raw) as Partial<Stored>;
    return { since: typeof v.since === "string" ? v.since : null, closed: Array.isArray(v.closed) ? v.closed.filter((x) => typeof x === "string") : [] };
  } catch {
    return { since: null, closed: [] };
  }
}

function save(key: string, s: Stored) {
  try {
    window.localStorage.setItem(key, JSON.stringify({ since: s.since, closed: s.closed.slice(-CLOSED_CAP) }));
  } catch {
    // storage blocked or full: it still works for this visit
  }
}

/** The chat's id from `/inbox?conversation=<id>`, the same key the new-chat pop-up uses. */
export function conversationKey(link: string | null): string | null {
  if (!link) return null;
  const m = /[?&]conversation=([^&#]+)/.exec(link);
  return m ? decodeURIComponent(m[1]) : null;
}

const maxIso = (a: string | null, b: string | null) => (a === null ? b : b === null ? a : a > b ? a : b);

const byNewest = (a: Notification, b: Notification) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0);

/** Several unread for the same link: only the newest. No link = never merged. */
function onePerLink(list: Notification[]): Notification[] {
  const seen = new Set<string>();
  const out: Notification[] = [];
  for (const n of [...list].sort(byNewest)) {
    if (n.link) {
      if (seen.has(n.link)) continue;
      seen.add(n.link);
    }
    out.push(n);
  }
  return out;
}

export function useNotificationStack(opts: {
  /** null until the bell's first load finished. */
  list: Notification[] | null;
  panelOpen: boolean;
  tenantId: string;
  userId: string;
}) {
  const { list, panelOpen, tenantId, userId } = opts;
  const pathname = usePathname();
  const key = storageKey(tenantId, userId);
  const [shown, setShown] = useState<Notification[]>([]);
  const storedRef = useRef<Stored>({ since: null, closed: [] });
  const seenRef = useRef<Set<string> | null>(null);
  // Newest created_at ever seen (the SERVER's clock, never the laptop's) and the fixed newest of the first load.
  const newestRef = useRef<string | null>(null);
  const baselineRef = useRef<string | null>(null);
  const listRef = useRef<Notification[]>([]);
  const shownRef = useRef<Notification[]>([]);
  const pathRef = useRef(pathname);
  pathRef.current = pathname;

  // Re-read storage before every use and merge (union of closed, later `since`), so another tab's saves are never erased.
  // Storage blocked: load() is empty, so the in-memory copy still works for this visit.
  const stored = () => {
    const fresh = load(key);
    const mem = storedRef.current;
    storedRef.current = { since: maxIso(mem.since, fresh.since), closed: [...fresh.closed, ...mem.closed.filter((x) => !fresh.closed.includes(x))] };
    return storedRef.current;
  };
  const watchingInbox = () =>
    pathRef.current.startsWith("/inbox") && typeof document !== "undefined" && document.visibilityState === "visible";
  const setShownBoth = useCallback((next: Notification[]) => {
    shownRef.current = next;
    setShown(next);
  }, []);
  const stamp = useCallback(() => {
    const s = stored();
    if (newestRef.current !== null) s.since = maxIso(s.since, newestRef.current);
    save(key, s);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // Going to /inbox with the tab visible: chat cards go (other types stay). This is not "emptying the stack".
  useEffect(() => {
    if (!watchingInbox()) return;
    const next = shownRef.current.filter((n) => n.type !== CHAT_TYPE);
    if (next.length !== shownRef.current.length) setShownBoth(next);
  }, [pathname, setShownBoth]);

  // The bell panel replaces the cards: opening clears them, and old unread ones may not come back afterwards.
  const wasOpen = useRef(false);
  useEffect(() => {
    if (panelOpen === wasOpen.current) return;
    wasOpen.current = panelOpen;
    if (panelOpen) setShownBoth([]);
    stamp();
  }, [panelOpen, setShownBoth, stamp]);

  useEffect(() => {
    if (list === null) return;
    const s = stored();
    const unread = list.filter((n) => !n.read_at);
    const unreadIds = new Set(unread.map((n) => n.id));
    listRef.current = list;
    for (const n of list) newestRef.current = maxIso(newestRef.current, n.created_at);

    if (seenRef.current === null) {
      // First load after opening EdgeX: the 3 newest unread, no sound. Everything in this list counts as "already known".
      seenRef.current = new Set(list.map((n) => n.id));
      baselineRef.current = newestRef.current;
      const eligible = unread.filter(
        (n) => !s.closed.includes(n.id) && (s.since === null || n.created_at > s.since) && !(n.type === CHAT_TYPE && watchingInbox()),
      );
      setShownBoth(panelOpen ? [] : onePerLink(eligible).slice(0, STACK_MAX));
      return;
    }

    const seen = seenRef.current;
    // "New" also means newer than the first load: the Unread tab loads the newest 30 UNREAD, which can be weeks old.
    const baseline = baselineRef.current;
    const fresh = unread.filter((n) => !seen.has(n.id) && !s.closed.includes(n.id) && (baseline === null || n.created_at > baseline));
    list.forEach((n) => seen.add(n.id));

    // On /inbox with the tab visible the person is looking at the chat: no card, no sound for chat messages.
    const inbox = watchingInbox();
    const wanted = fresh.filter((n) => !(n.type === CHAT_TYPE && inbox));

    // One ding per poll. A chat message rings only when it is not muted and the pop-up has not just rung for the same chat.
    let muted = false;
    try {
      muted = window.localStorage.getItem(CHAT_SOUND_MUTE_KEY) === "1";
    } catch {
      // unreadable: treat as not muted
    }
    const chatKeys = wanted.filter((n) => n.type === CHAT_TYPE).map((n) => conversationKey(n.link) ?? n.id);
    const others = wanted.filter((n) => n.type !== CHAT_TYPE);
    if (others.length > 0) {
      playDing();
      noteRang(chatKeys, "bell");
    } else if (chatKeys.length > 0 && !muted && !recentlyRang(chatKeys, "bell")) {
      playDing(chatKeys, "bell");
    }

    // Cards: gone when read elsewhere; new ones on top (one per link), cap 3. The open panel shows no cards.
    const kept = shownRef.current.filter((n) => unreadIds.has(n.id));
    if (panelOpen) {
      if (kept.length !== shownRef.current.length) setShownBoth(kept);
      return;
    }
    const merged = onePerLink([...wanted, ...kept]).slice(0, STACK_MAX);
    const same = merged.length === shownRef.current.length && merged.every((n, i) => n.id === shownRef.current[i].id);
    if (!same) setShownBoth(merged);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [list]);

  /** Removes a card (closed or opened). The last one going empties the stack: only newer notifications may appear after that. */
  const remove = useCallback(
    (id: string, remember: boolean) => {
      const s = stored();
      // The card stood for every unread notification with the same link: they stay unread in the bell but do not come back as cards.
      const card = shownRef.current.find((n) => n.id === id);
      const covered = [id, ...(card?.link ? listRef.current.filter((n) => !n.read_at && n.link === card.link).map((n) => n.id) : [])];
      if (remember || covered.length > 1) s.closed = [...s.closed.filter((x) => !covered.includes(x)), ...covered];
      const next = shownRef.current.filter((n) => n.id !== id);
      if (next.length === 0 && newestRef.current !== null) s.since = maxIso(s.since, newestRef.current);
      save(key, s);
      setShownBoth(next);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key, setShownBoth],
  );

  return { shown, close: (id: string) => remove(id, true), done: (id: string) => remove(id, false) };
}
