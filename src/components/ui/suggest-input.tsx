"use client";

// EDGEX-228: the one "suggestions as you type" box. Was the Add application AutocompleteInput
// (application-tracking/components/autocomplete-input.tsx, which now re-exports this), promoted so
// filters and forms share it. A text box first: whatever is typed is the value, and a suggestion is
// only a shortcut to a full name. Matching is "contains", case-insensitive, trimmed.
//
// Keyboard: ↓ / ↑ move, Enter picks, Esc closes only the list. The list is its own Radix layer, so
// Esc (and a click inside it) never reaches the Dialog or filter popover around it (EDGEX-224).

import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { CaretUpDownIcon, MagnifyingGlassIcon, PlusIcon } from "@/components/icons";
import { cn } from "@/lib/utils";
import { Input } from "@/components/ui/input";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogCancel,
  AlertDialogAction,
} from "@/components/ui/alert-dialog";

export interface SuggestItem {
  value: string;
  /** How many records carry this value (filters only). */
  count?: number;
}

export interface SuggestGroup {
  /** Small heading above the group ("Programs at …"). Omit for a plain list. */
  label?: string;
  items: Array<string | SuggestItem>;
}

export interface SuggestInputProps {
  value: string;
  onChange: (val: string) => void;
  /** A plain list. Ignored when `groups` is given. */
  suggestions?: string[];
  /** Grouped suggestions, shown in this order (e.g. "Programs at X" first, then "Other programs"). */
  groups?: SuggestGroup[];
  placeholder?: string;
  id?: string;
  onCreateNew?: (val: string) => Promise<void>;
  /** Noun for the confirm dialog copy, e.g. "university", "program". Defaults to "item". */
  createLabel?: string;
  /** Skip the built-in "Create X?" confirm and call onCreateNew immediately on select —
   *  for callers with their own richer confirmation UI (e.g. University's combined
   *  create-with-programs dialog). */
  skipConfirm?: boolean;
  /** Offer a `Use "…"` row that keeps exactly what was typed when it isn't in the list (forms without onCreateNew). */
  keepTyped?: boolean;
  /** Shown when the typed text matches nothing (filters: "Apply still searches for what you typed"). */
  emptyText?: string;
  /** Caret on the right (form field, default), a search glass on the left (filter value), or none (tight grid cells). */
  icon?: "caret" | "search" | "none";
  autoFocus?: boolean;
  /** Runs when the box gets focus (e.g. to load suggestions lazily on first focus). */
  onFocus?: () => void;
  disabled?: boolean;
  className?: string;
  inputClassName?: string;
  "aria-label"?: string;
}

type Row =
  | { kind: "heading"; label: string; key: string }
  | { kind: "option"; value: string; count?: number; index: number; key: string }
  | { kind: "create" | "keep"; value: string; index: number; key: string };
/** A row that can be highlighted and picked (everything but a group heading). */
type PickRow = Exclude<Row, { kind: "heading" }>;

// A long list stays fast to type into: rows past this cap per group are not rendered (the box scrolls ~8).
const MAX_PER_GROUP = 50;

const norm = (s: string) => s.trim().toLowerCase();

/** The label with the first case-insensitive match of `query` in bold. */
export function highlightMatch(label: string, query: string): ReactNode {
  const q = query.trim();
  if (!q) return label;
  const at = label.toLowerCase().indexOf(q.toLowerCase());
  if (at < 0) return label;
  return (
    <>
      {label.slice(0, at)}
      <b className="font-semibold text-ds-ink">{label.slice(at, at + q.length)}</b>
      {label.slice(at + q.length)}
    </>
  );
}

/** Rows for the list: group headings, matching options (contains, case-insensitive, trimmed), then Create / Use. */
export function buildSuggestRows(
  groups: SuggestGroup[],
  typed: string,
  extra: { create?: boolean; keep?: boolean },
): { rows: Row[]; picks: PickRow[] } {
  const q = norm(typed);
  const rows: Row[] = [];
  const picks: PickRow[] = [];
  const seen = new Set<string>();
  let exact = false;
  groups.forEach((g, gi) => {
    const matched: SuggestItem[] = [];
    for (const raw of g.items) {
      const item = typeof raw === "string" ? { value: raw } : raw;
      const k = norm(item.value);
      if (!k || seen.has(k)) continue;
      if (k === q) exact = true;
      if (q && !k.includes(q)) continue;
      seen.add(k);
      matched.push(item);
    }
    if (matched.length === 0) return;
    if (g.label) rows.push({ kind: "heading", label: g.label, key: `h${gi}` });
    for (const item of matched.slice(0, MAX_PER_GROUP)) {
      const row: PickRow = { kind: "option", value: item.value, count: item.count, index: picks.length, key: `o${gi}:${item.value}` };
      rows.push(row);
      picks.push(row);
    }
  });
  const trimmed = typed.trim();
  if (trimmed && !exact && (extra.create || extra.keep)) {
    const row: PickRow = { kind: extra.create ? "create" : "keep", value: trimmed, index: picks.length, key: "__typed__" };
    rows.push(row);
    picks.push(row);
  }
  return { rows, picks };
}

export function SuggestInput({
  value,
  onChange,
  suggestions = [],
  groups,
  placeholder,
  id,
  onCreateNew,
  createLabel = "item",
  skipConfirm = false,
  keepTyped = false,
  emptyText,
  icon = "caret",
  autoFocus,
  onFocus,
  disabled,
  className,
  inputClassName,
  "aria-label": ariaLabel,
}: SuggestInputProps) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [creating, setCreating] = useState(false);
  const [pendingCreate, setPendingCreate] = useState<string | null>(null);
  const anchorRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  const { rows, picks } = buildSuggestRows(groups ?? [{ items: suggestions }], value, {
    create: !!onCreateNew,
    keep: keepTyped && !onCreateNew,
  });
  const showEmpty = picks.length === 0 && !!emptyText && value.trim().length > 0;
  const listShown = open && (picks.length > 0 || showEmpty);
  const activeIndex = Math.min(active, Math.max(picks.length - 1, 0));

  function choose(row: PickRow) {
    setOpen(false);
    if (row.kind === "create") {
      if (skipConfirm) onCreateNew?.(row.value);
      else setPendingCreate(row.value);
      return;
    }
    onChange(row.value);
  }

  function moveTo(next: number) {
    setActive(next);
    // jsdom has no scrollIntoView; real browsers keep the active row visible in the ~8-row box.
    listRef.current?.querySelector<HTMLElement>(`[data-index="${next}"]`)?.scrollIntoView?.({ block: "nearest" });
  }

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!open) {
        setOpen(true);
        setActive(0);
        return;
      }
      if (picks.length === 0) return;
      moveTo(e.key === "ArrowDown" ? Math.min(activeIndex + 1, picks.length - 1) : Math.max(activeIndex - 1, 0));
    } else if (e.key === "Enter") {
      if (!listShown || picks.length === 0) return;
      e.preventDefault();
      choose(picks[activeIndex]);
    } else if (e.key === "Escape") {
      // The list is the top Radix layer, so Radix closes only it; this also stops the key here.
      if (!listShown) return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    }
  }

  const activeRow = listShown ? picks[activeIndex] : undefined;

  return (
    <>
      <Popover open={listShown} onOpenChange={(v) => { if (!v) setOpen(false); }}>
        <PopoverAnchor asChild>
          <div ref={anchorRef} className={cn("relative", className)}>
            {icon === "search" && (
              <MagnifyingGlassIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-ds-faint" aria-hidden />
            )}
            <Input
              id={id}
              value={value}
              autoFocus={autoFocus}
              role="combobox"
              aria-label={ariaLabel}
              aria-expanded={listShown}
              aria-controls={listShown ? listId : undefined}
              aria-autocomplete="list"
              aria-activedescendant={activeRow ? `${listId}-${activeRow.index}` : undefined}
              onChange={(e) => {
                onChange(e.target.value);
                setActive(0);
                if (!open && e.target.value) setOpen(true);
              }}
              onFocus={() => { setOpen(true); onFocus?.(); }}
              disabled={disabled}
              onClick={() => setOpen(true)}
              onKeyDown={onKeyDown}
              placeholder={placeholder}
              className={cn(icon === "search" && "pl-8", icon === "caret" && "pr-8", inputClassName)}
              autoComplete="off"
            />
            {icon === "caret" && (
              <CaretUpDownIcon className="pointer-events-none absolute top-1/2 right-2 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            )}
          </div>
        </PopoverAnchor>
        <PopoverContent
          className="w-(--radix-popover-trigger-width) min-w-56 p-1"
          align="start"
          sideOffset={4}
          onOpenAutoFocus={(e) => e.preventDefault()}
          onCloseAutoFocus={(e) => e.preventDefault()}
          // Clicking back into the box itself is not "outside".
          onInteractOutside={(e) => {
            if (anchorRef.current?.contains(e.target as Node)) e.preventDefault();
          }}
          onWheel={(e) => e.stopPropagation()}
        >
          <div ref={listRef} id={listId} role="listbox" data-suggest-list className="max-h-72 overflow-y-auto">
            {showEmpty && <p className="px-2 py-2 text-xs text-ds-faint">{emptyText}</p>}
            {rows.map((row) => {
              if (row.kind === "heading") {
                return (
                  <div key={row.key} role="presentation" className="px-2 pt-2 pb-1 text-xs font-medium text-ds-faint">
                    {row.label}
                  </div>
                );
              }
              const isActive = row.index === activeIndex;
              return (
                <div
                  key={row.key}
                  id={`${listId}-${row.index}`}
                  role="option"
                  aria-selected={isActive}
                  data-index={row.index}
                  data-active={isActive || undefined}
                  // mousedown would blur the box first; keep focus in it, pick on click.
                  onMouseDown={(e) => e.preventDefault()}
                  onMouseEnter={() => setActive(row.index)}
                  onClick={() => choose(row)}
                  className={cn(
                    "flex min-h-8 cursor-default items-center gap-2 rounded-ds-sm px-2 py-1.5 text-sm leading-5 text-ds-text select-none",
                    isActive && "bg-ds-hover",
                    row.kind !== "option" && "mt-1 border-t border-ds-divider",
                    row.kind === "create" && "font-medium text-primary",
                    row.kind === "keep" && "text-ds-muted",
                  )}
                >
                  {row.kind === "option" ? (
                    <>
                      <span className="min-w-0 flex-1 truncate">{highlightMatch(row.value, value)}</span>
                      {row.count !== undefined && (
                        <span className="shrink-0 rounded-ds-xs bg-ds-sunken px-1.5 text-xs text-ds-muted tabular-nums">{row.count}</span>
                      )}
                    </>
                  ) : (
                    <>
                      <PlusIcon className="size-4 shrink-0" aria-hidden />
                      <span className="min-w-0 truncate">{row.kind === "create" ? `Create "${row.value}"` : `Use "${row.value}"`}</span>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </PopoverContent>
      </Popover>

      {onCreateNew && !skipConfirm && (
        <AlertDialog open={pendingCreate !== null} onOpenChange={(v) => { if (!v && !creating) setPendingCreate(null); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Create &quot;{pendingCreate}&quot;?</AlertDialogTitle>
              <AlertDialogDescription>
                This will add &ldquo;{pendingCreate}&rdquo; to your {createLabel} list. It becomes available to everyone and appears in Settings.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={creating} onClick={() => setPendingCreate(null)}>
                Cancel
              </AlertDialogCancel>
              <AlertDialogAction
                disabled={creating}
                onClick={async (e) => {
                  e.preventDefault();
                  if (!onCreateNew || !pendingCreate) return;
                  setCreating(true);
                  await onCreateNew(pendingCreate);
                  setCreating(false);
                  setPendingCreate(null);
                }}
              >
                {creating ? "Adding…" : "Create"}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}
    </>
  );
}
