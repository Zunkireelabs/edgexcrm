"use client";

// The two list panels that live inside the filter popovers (EDGEX-116):
//   FieldMenuPanel  — "Filter by…" search + Most used / All fields, type icons, option count + chevron
//   ValuesPanel     — "Search stages…" + checkbox rows, colour dot, right-aligned per-option count
// Both match temp_ss/leads-table-v2.html: 32px rows, hairline search row, 14px/500 Inter.

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { CaretLeftIcon, CaretRightIcon, MagnifyingGlassIcon } from "@/components/icons";
import type { FieldDef } from "@/lib/filters/types";
import { cn } from "@/lib/utils";
import { useInSheet } from "@/components/ui/bottom-sheet";
import { FieldIcon } from "./field-icon";
import { filterOptionRows, type OptionRow } from "./option-view";
import { FILTER_BOX, FILTER_BOX_ON, ITEM, ITEM_ON, KBD, META, POP_FOOT, POP_LABEL, POP_SEARCH, POP_SEP } from "./tokens";

/** Up/Down/Enter roving highlight for a searchable list. */
function useListNav(length: number) {
  // In a phone sheet nothing is highlighted until an arrow key is pressed (-1).
  const inSheet = useInSheet();
  const [active, setActive] = useState(inSheet ? -1 : 0);
  const clamped = active < 0 ? -1 : length === 0 ? 0 : Math.min(active, length - 1);
  function onKeyDown(e: KeyboardEvent, onEnter: (index: number) => void) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((Math.max(clamped, -1) + 1) % Math.max(length, 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive(clamped < 0 ? Math.max(length, 1) - 1 : (clamped - 1 + Math.max(length, 1)) % Math.max(length, 1));
    } else if (e.key === "Enter" && length > 0) {
      e.preventDefault();
      onEnter(Math.max(clamped, 0));
    }
  }
  return { active: clamped, setActive, onKeyDown };
}

function SearchRow({
  value,
  onChange,
  placeholder,
  onKeyDown,
  inputRef,
  onBack,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder: string;
  onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => void;
  inputRef?: React.RefObject<HTMLInputElement | null>;
  /** Back to the field list (values panel opened from the field list only). */
  onBack?: () => void;
}) {
  const inSheet = useInSheet();
  return (
    <div className={cn(POP_SEARCH, inSheet && "!h-11 !rounded-[10px] !border-b-0 !bg-black/[.04] !shadow-none")}>
      {onBack ? (
        <button
          type="button"
          aria-label="Back to fields"
          onClick={onBack}
          className="-ml-1 inline-flex size-6 shrink-0 items-center justify-center rounded-[6px] text-black/[.56] hover:bg-black/[.04] hover:text-ds-ink"
        >
          <CaretLeftIcon className="size-3.5" />
        </button>
      ) : (
        <MagnifyingGlassIcon className="size-[15px] shrink-0" />
      )}
      <input
        ref={inputRef}
        autoFocus={!inSheet}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={onKeyDown}
        placeholder={placeholder}
        aria-label={placeholder}
        className={cn("h-full min-w-0 flex-1 bg-transparent text-ds-ink outline-none placeholder:text-black/[.40]", inSheet ? "text-[16px]" : "text-[14px]")}
      />
    </div>
  );
}

/** "No {plural} match "{q}"" empty state (EDGEX-236 block 8). */
function NoResults({ plural, query, onClear }: { plural: string; query: string; onClear: () => void }) {
  return (
    <div data-testid="filter-no-results" className="flex flex-col items-center gap-1 px-4 py-6 text-center">
      <p className="text-[13.5px] font-medium text-ds-ink">
        No {plural} match &ldquo;{query.trim()}&rdquo;
      </p>
      <p className="text-[12px] text-black/[.56]">Check the spelling or clear the search.</p>
      <button
        type="button"
        onClick={onClear}
        className="mt-2 inline-flex h-7 items-center rounded-[8px] px-2.5 text-[12.5px] font-medium text-ds-ink shadow-[inset_0_0_0_1px_rgba(0,0,0,.14)] hover:bg-black/[.04]"
      >
        Clear search
      </button>
    </div>
  );
}

function Skeleton() {
  return (
    <div data-testid="filter-loading" aria-hidden="true" className="space-y-1 px-2.5 py-1">
      {[70, 54, 62, 46].map((w) => (
        <div key={w} className="flex h-8 items-center gap-[9px]">
          <span className="size-[14px] shrink-0 animate-pulse rounded-[4px] bg-black/[.06]" />
          <span className="h-3 animate-pulse rounded-full bg-black/[.06]" style={{ width: `${w}%` }} />
        </div>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------------------

export interface FieldMenuPanelProps {
  fields: FieldDef[];
  /** Registry keys shown first under "Most used" (those the tenant can actually filter by). */
  mostUsedKeys: string[];
  /** How many values the field already has in the filter (shown as a small number), or undefined. */
  activeCount?: (field: FieldDef) => number | undefined;
  onSelect: (field: FieldDef) => void;
}

export function FieldMenuPanel({ fields, mostUsedKeys, activeCount, onSelect }: FieldMenuPanelProps) {
  const [query, setQuery] = useState("");

  const pickable = useMemo(() => fields.filter((f) => f.filterable && !f.hiddenFromPicker), [fields]);
  const { mostUsed, rest } = useMemo(() => {
    const byKey = new Map(pickable.map((f) => [f.key, f]));
    const top = mostUsedKeys.map((k) => byKey.get(k)).filter((f): f is FieldDef => !!f);
    const topKeys = new Set(top.map((f) => f.key));
    return { mostUsed: top, rest: pickable.filter((f) => !topKeys.has(f.key)) };
  }, [pickable, mostUsedKeys]);

  const q = query.trim().toLowerCase();
  const searching = q.length > 0;
  const flat = useMemo(
    () => (searching ? pickable.filter((f) => f.label.toLowerCase().includes(q)) : [...mostUsed, ...rest]),
    [searching, pickable, q, mostUsed, rest],
  );
  const nav = useListNav(flat.length);

  function row(field: FieldDef, index: number) {
    const n = activeCount?.(field);
    return (
      <button
        key={field.key}
        type="button"
        role="option"
        aria-selected={nav.active === index}
        data-active={nav.active === index}
        onMouseEnter={() => nav.setActive(index)}
        onClick={() => onSelect(field)}
        className={cn(ITEM, "group")}
      >
        <FieldIcon field={field} className="size-4 shrink-0 text-black/[.56] group-hover:text-ds-ink group-data-[active=true]:text-ds-ink" />
        <span className="truncate">{field.label}</span>
        <span className="ml-auto flex items-center gap-1">
          {n !== undefined && n > 0 && (
            <span
              aria-label={`${n} active`}
              className="inline-flex h-4 min-w-4 items-center justify-center rounded-[5px] bg-black/[.06] px-1 text-[11px] font-medium text-ds-ink"
            >
              {n}
            </span>
          )}
          <CaretRightIcon className="size-3 text-black/[.40]" />
        </span>
      </button>
    );
  }

  return (
    <div className="w-[280px]" role="listbox" aria-label="Filter by field">
      <SearchRow
        value={query}
        onChange={setQuery}
        placeholder="Filter by…"
        onKeyDown={(e) => nav.onKeyDown(e, (i) => onSelect(flat[i]))}
      />
      <div className="max-h-[320px] overflow-y-auto">
        {flat.length === 0 && <NoResults plural="fields" query={query} onClear={() => setQuery("")} />}
        {!searching && mostUsed.length > 0 && <div className={POP_LABEL}>Most used</div>}
        {!searching && mostUsed.map((f, i) => row(f, i))}
        {!searching && mostUsed.length > 0 && rest.length > 0 && (
          <>
            <div className={POP_SEP} />
            <div className={POP_LABEL}>All fields</div>
          </>
        )}
        {!searching && rest.map((f, i) => row(f, mostUsed.length + i))}
        {searching && flat.map((f, i) => row(f, i))}
      </div>
      <div className={POP_FOOT}>
        <span className="inline-flex items-center gap-1">
          <kbd className={KBD}>↑</kbd>
          <kbd className={KBD}>↓</kbd> move
        </span>
        <span className="inline-flex items-center gap-1">
          <kbd className={KBD}>↵</kbd> open
        </span>
        <span className="ml-auto">Esc to close</span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------

const PLURAL_BY_KEY: Record<string, string> = {
  stage: "stages",
  assignees: "people",
  collaborators: "people",
  source: "sources",
  tags: "tags",
  destinations: "destinations",
};

export interface ValuesPanelProps {
  field: FieldDef;
  rows: OptionRow[];
  selected: string[];
  onToggle: (value: string) => void;
  /** Counts are still arriving: show the rows now, numbers when they land. */
  countsLoading?: boolean;
  /** Options themselves are still arriving: 4 skeleton rows instead of the list. */
  loading?: boolean;
  /** Back to the field list. Omit when the panel was opened from a chip. */
  onBack?: () => void;
  /** Remove every picked value of this field. */
  onClear?: () => void;
  /** Close the surface (phone sheet "Done"). */
  onDone?: () => void;
}

export function ValuesPanel({ field, rows, selected, onToggle, countsLoading, loading, onBack, onClear, onDone }: ValuesPanelProps) {
  const [query, setQuery] = useState("");
  const inSheet = useInSheet();
  // Picked values sit on top, but only as they were when the panel opened: ticking a row must not
  // make it jump under the mouse.
  const [openPicked] = useState(() => new Set(selected));
  const ordered = useMemo(() => {
    const first = rows.filter((r) => openPicked.has(r.value));
    return first.length === 0 || first.length === rows.length ? rows : [...first, ...rows.filter((r) => !openPicked.has(r.value))];
  }, [rows, openPicked]);
  const splitAt = ordered.length === rows.length ? ordered.filter((r) => openPicked.has(r.value)).length : 0;
  const visible = useMemo(() => filterOptionRows(ordered, query), [ordered, query]);
  const nav = useListNav(visible.length);
  const listRef = useRef<HTMLDivElement>(null);
  const plural = PLURAL_BY_KEY[field.key] ?? field.label.toLowerCase();
  const placeholder = `Search ${plural}…`;
  const picked = new Set(selected);
  const searching = query.trim().length > 0;

  // Keep the highlighted row in view while arrowing through a long list.
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: "nearest" });
  }, [nav.active]);

  function onKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    // Space picks the highlighted row while the search box is empty; once typing, it is a space.
    if (e.key === " " && query === "" && visible.length > 0 && nav.active >= 0) {
      e.preventDefault();
      onToggle(visible[nav.active].value);
      return;
    }
    nav.onKeyDown(e, (i) => onToggle(visible[i].value));
  }

  return (
    <div className={inSheet ? "w-full" : "w-[300px]"} role="listbox" aria-multiselectable="true" aria-label={field.label}>
      <SearchRow value={query} onChange={setQuery} placeholder={placeholder} onKeyDown={onKeyDown} onBack={onBack} />
      <div className={cn(POP_LABEL, "flex items-center justify-between")}>
        <span>{field.label}</span>
        {selected.length > 0 && <span data-testid="filter-picked-count">{selected.length} picked</span>}
      </div>
      <div ref={listRef} className="max-h-[320px] overflow-y-auto">
        {loading && <Skeleton />}
        {!loading && visible.length === 0 && <NoResults plural={plural} query={query} onClear={() => setQuery("")} />}
        {!loading &&
          visible.map((row, i) => {
            const on = picked.has(row.value);
            return (
              <div key={row.value}>
                {!searching && splitAt > 0 && i === splitAt && <div className={POP_SEP} />}
                <button
                  type="button"
                  role="option"
                  aria-selected={on}
                  data-active={nav.active === i}
                  onMouseEnter={() => nav.setActive(i)}
                  onClick={() => !row.disabled && onToggle(row.value)}
                  disabled={row.disabled}
                  className={cn(
                    ITEM,
                    "group",
                    on && ITEM_ON,
                    inSheet && "!h-11 !text-[15px]",
                    row.disabled && "pointer-events-none text-black/[.40] hover:bg-transparent hover:text-black/[.40]",
                  )}
                >
                  <span
                    aria-hidden="true"
                    data-filter-box
                    data-on={on}
                    className={cn(FILTER_BOX, inSheet && "size-5 rounded-[5.5px]", on && FILTER_BOX_ON)}
                  >
                    {on && (
                      <svg viewBox="0 0 10 10" className={cn("text-white", inSheet ? "size-[14px]" : "size-[10px]")} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M2 5.2 4.1 7.3 8 2.9" />
                      </svg>
                    )}
                  </span>
                  {row.color && <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: row.color }} />}
                  <span className="min-w-0 truncate">
                    {row.label}
                    {row.disabled && row.hint && <span className="block text-[12px] text-black/[.40]">{row.hint}</span>}
                  </span>
                  {row.count !== undefined ? (
                    <span className={cn(META, "ml-auto")}>{row.count.toLocaleString()}</span>
                  ) : countsLoading ? (
                    <span aria-hidden="true" className="ml-auto h-3 w-6 animate-pulse rounded-full bg-black/[.06]" />
                  ) : null}
                </button>
              </div>
            );
          })}
      </div>
      {inSheet ? (
        <div className="sticky bottom-0 z-10 flex items-center gap-2 border-t border-black/[.06] bg-white px-2 py-2" data-testid="filter-sheet-footer">
          {onClear && (
            <button
              type="button"
              data-testid="filter-clear"
              onClick={onClear}
              disabled={selected.length === 0}
              className="h-11 flex-1 rounded-[10px] text-[15px] font-medium text-ds-ink shadow-[inset_0_0_0_1px_rgba(0,0,0,.14)] disabled:text-black/[.40]"
            >
              Clear
            </button>
          )}
          <button
            type="button"
            data-testid="filter-done"
            onClick={onDone}
            className="h-11 flex-1 rounded-[10px] bg-[#266df0] text-[15px] font-medium text-white"
          >
            Done
          </button>
        </div>
      ) : (
        <div className={POP_FOOT}>
          <span className="inline-flex items-center gap-1">
            <kbd className={KBD}>↑</kbd>
            <kbd className={KBD}>↓</kbd> move
          </span>
          <span className="inline-flex items-center gap-1">
            <kbd className={KBD}>␣</kbd> pick
          </span>
          {onClear && (
            <button
              type="button"
              data-testid="filter-clear"
              onClick={onClear}
              disabled={selected.length === 0}
              className="ml-auto rounded-[6px] px-1.5 py-0.5 font-medium text-black/[.63] hover:bg-black/[.04] hover:text-ds-ink disabled:pointer-events-none disabled:text-black/[.40]"
            >
              Clear
            </button>
          )}
        </div>
      )}
    </div>
  );
}
