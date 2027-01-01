"use client";

// EDGEX-285: the notification cards under the bell. Presentational: the rules live in use-notification-stack.ts.
// Front card is readable and focusable; up to 2 more peek out behind (smaller, inert). White card, 64px, hairline ring + soft shadow.

import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { XIcon } from "@/components/icons";
import { DEFAULT_META, NOTIFICATION_META, formatRelativeTime, type Notification } from "./notification-card";

const CARD_H = 64;
const PEEK = 8;

/**
 * Where the cards are drawn: under the header, over the page. No height in the flow, so the page never moves
 * (EDGEX-331), and clicks pass through everywhere but the card. Above the lead preview (z-40), below dialogs and menus (z-50).
 */
export function NotificationStackSlot({ slotRef }: { slotRef: (el: HTMLDivElement | null) => void }) {
  return (
    <div className="relative h-0 shrink-0 print:hidden">
      <div ref={slotRef} data-testid="notification-stack-slot" className="pointer-events-none absolute inset-x-0 top-0 z-[45]" />
    </div>
  );
}

export function NotificationStack({
  cards,
  bellRef,
  onOpen,
  onClose,
}: {
  cards: Notification[];
  /** The real bell button: the small arrow lines up with it (the user menu next to it varies in width). */
  bellRef: RefObject<HTMLElement | null>;
  onOpen: (n: Notification) => void;
  onClose: (n: Notification) => void;
}) {
  const stackRef = useRef<HTMLDivElement>(null);
  const [arrowRight, setArrowRight] = useState(47);

  useLayoutEffect(() => {
    const measure = () => {
      const bell = bellRef.current?.getBoundingClientRect();
      const stack = stackRef.current?.getBoundingClientRect();
      if (bell && stack && bell.width > 0) setArrowRight(Math.max(12, Math.round(stack.right - (bell.left + bell.width / 2) - 5)));
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [bellRef, cards.length]);

  return (
    <div role="status" aria-live="polite" className={cards.length > 0 ? "flex justify-end pb-2.5 pl-2 pr-2 pt-1" : "sr-only"}>
      {cards.length > 0 && (
        <div
          ref={stackRef}
          data-testid="notification-stack"
          className="pointer-events-auto relative w-[420px] max-w-full transition-[height] duration-200 motion-reduce:transition-none"
          style={{ height: CARD_H + PEEK * (cards.length - 1) }}
        >
          <span
            aria-hidden
            className="absolute z-[11] size-[10px] rotate-45 rounded-tl-[2px] bg-white shadow-[-1px_-1px_0_rgba(0,0,0,.1)]"
            style={{ top: -5, right: arrowRight }}
          />
          {cards.map((n, d) => {
            const { Icon, tint, action } = NOTIFICATION_META[n.type] ?? DEFAULT_META;
            const front = d === 0;
            const openable = !!n.link;
            return (
              <div
                key={n.id}
                data-testid="notification-card"
                data-depth={d}
                inert={!front}
                className="absolute inset-x-0 top-0 flex h-16 origin-bottom items-center gap-[11px] rounded-xl bg-white pl-3 pr-2 text-ds-ink shadow-[0_0_0_1px_rgba(0,0,0,.1),0_6px_18px_rgba(16,24,40,.13)] transition-transform duration-[260ms] animate-in fade-in slide-in-from-top-2 motion-reduce:animate-none motion-reduce:transition-none"
                style={{
                  zIndex: 10 - d,
                  transform: d === 0 ? undefined : `translateY(${PEEK * d}px) scale(${1 - 0.045 * d})`,
                }}
              >
                <div className={front ? "contents" : "contents [&>*]:invisible"}>
                  <span className={`grid size-9 flex-none place-items-center rounded-[10px] ${tint}`}>
                    <Icon className="size-[19px]" />
                  </span>
                  <button
                    type="button"
                    onClick={() => onOpen(n)}
                    className="min-w-0 flex-1 rounded-md py-2 text-left outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-accent"
                  >
                    <span className="block truncate text-[13.5px] font-semibold leading-5">
                      {n.title}
                      <em className="ml-1.5 text-[12.5px] font-normal not-italic text-ds-muted">{formatRelativeTime(new Date(n.created_at))}</em>
                    </span>
                    <span className="block truncate text-[13px] leading-5 text-ds-muted">{n.message}</span>
                  </button>
                  {openable && (
                    <button
                      type="button"
                      onClick={() => onOpen(n)}
                      className="h-7 flex-none rounded-ds-sm border border-[#dcdee2] bg-white px-2.5 text-[13px] font-medium hover:bg-[#f6f7f9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-accent max-sm:hidden"
                    >
                      {action}
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label="Close notification"
                    onClick={() => onClose(n)}
                    className="grid size-7 flex-none place-items-center rounded-ds-sm text-ds-muted hover:bg-[#f6f7f9] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ds-accent"
                  >
                    <XIcon className="size-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
