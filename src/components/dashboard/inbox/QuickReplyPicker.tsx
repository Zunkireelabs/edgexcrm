"use client";

// EDGEX-287: saved answers for the message box. Picking one inserts it at the cursor; it never sends anything.

import { useCallback, useEffect, useRef, useState } from "react";
import { LightningIcon } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { QuickRepliesManager, type QuickReply } from "./QuickRepliesManager";

interface QuickReplyPickerProps {
  conversationId: string;
  /** WhatsApp window closed (same rule as the paperclip). */
  disabled?: boolean;
  /** Owner/admin: can add and manage. */
  isAdmin: boolean;
  /** Called with the text and the chat the popover was opened in; the thread ignores it if the chat has changed. */
  onInsert: (body: string, conversationId: string) => void;
}

// Every typed word must appear in the title or body (cmdk's default fuzzy filter matches scattered letters).
const wordFilter = (value: string, search: string) => {
  const hay = value.toLowerCase();
  return search.toLowerCase().split(/\s+/).filter(Boolean).every((w) => hay.includes(w)) ? 1 : 0;
};

export function QuickReplyPicker({ conversationId, disabled, isAdmin, onInsert }: QuickReplyPickerProps) {
  const [open, setOpen] = useState(false);
  const [manage, setManage] = useState(false);
  const [list, setList] = useState<QuickReply[] | null>(null);
  const [failed, setFailed] = useState(false);
  const openedFor = useRef(conversationId);
  // Esc / click-away hand focus back to the button; a pick (focus goes to the message box) or opening the manager must not.
  const keepFocus = useRef(false);

  // Switching chats closes the popover, so a pick can never land in another chat's draft.
  useEffect(() => {
    setOpen(false);
  }, [conversationId]);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      const res = await fetch("/api/v1/inbox/quick-replies");
      if (!res.ok) throw new Error(String(res.status));
      setList(((await res.json()) as { data: QuickReply[] }).data ?? []);
    } catch {
      setFailed(true);
    }
  }, []);

  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (next) {
      keepFocus.current = false;
      openedFor.current = conversationId;
      setList(null);
      void load();
    }
  };

  const pick = (body: string) => {
    keepFocus.current = true;
    onInsert(body, openedFor.current);
    setOpen(false);
  };

  return (
    <>
      <Popover open={open && !disabled} onOpenChange={onOpenChange}>
        <PopoverTrigger asChild>
          <Button type="button" variant="outline" size="icon" disabled={disabled} className="shrink-0 h-10 w-10" title="Quick replies" aria-label="Quick replies">
            <LightningIcon className="w-4 h-4" />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-[min(320px,calc(100vw-32px))] p-0" onCloseAutoFocus={(e) => { if (keepFocus.current) e.preventDefault(); }}>
          {failed ? (
            <div className="p-3 text-sm text-muted-foreground">
              Couldn&apos;t load quick replies.{" "}
              <button type="button" className="underline" onClick={() => { setList(null); void load(); }}>Try again</button>
            </div>
          ) : list === null ? (
            <div className="p-3 text-sm text-muted-foreground">Loading…</div>
          ) : list.length === 0 ? (
            <div className="p-3 text-sm text-muted-foreground">
              {isAdmin ? (
                <>
                  No quick replies yet.{" "}
                  <button type="button" className="underline" onClick={() => { keepFocus.current = true; setOpen(false); setManage(true); }}>Add one</button>
                </>
              ) : (
                "No quick replies yet. Ask an admin to add them."
              )}
            </div>
          ) : (
            <Command filter={wordFilter}>
              <CommandInput placeholder="Search quick replies…" />
              <CommandList>
                <CommandEmpty>No match.</CommandEmpty>
                {list.map((q) => (
                  <CommandItem key={q.id} value={`${q.title} ${q.body}`} onSelect={() => pick(q.body)} className="flex-col items-start gap-0.5">
                    <span className="text-sm font-medium">{q.title}</span>
                    <span className="line-clamp-1 text-xs font-normal text-muted-foreground">{q.body}</span>
                  </CommandItem>
                ))}
              </CommandList>
            </Command>
          )}
          {isAdmin && (
            <div className="border-t px-3 py-2">
              <button type="button" className="text-xs text-muted-foreground hover:text-foreground" onClick={() => { keepFocus.current = true; setOpen(false); setManage(true); }}>
                Manage quick replies
              </button>
            </div>
          )}
        </PopoverContent>
      </Popover>
      {isAdmin && <QuickRepliesManager open={manage} onOpenChange={setManage} list={list} failed={failed} onChange={setList} reload={load} />}
    </>
  );
}
