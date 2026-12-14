"use client"

// EDGEX-145 Dialogs v1: ONE searchable dropdown (Popover + the shared cmdk Command), Attio behaviour and look.
// API mirrors how Radix Select is used (value / onValueChange / options). Single or multiple, optional groups,
// optional footer action ("Create …"), search row on by default (searchable={false} to hide).
//
// Keyboard: ↑/↓ move the highlight (starts on the selected item, else the first), Enter picks, Esc closes and
// Radix returns focus to the trigger, Tab closes. Roles: trigger = combobox, list = listbox, rows = option.
// z-index: PopoverContent is z-50, rendered after the dialog in the portal order, so it sits above a dialog.

import * as React from "react"
import { Command as CommandPrimitive } from "cmdk"
import { CaretUpDownIcon, CheckIcon, MagnifyingGlassIcon } from "@/components/icons"
import { cn } from "@/lib/utils"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Command, CommandGroup, CommandItem, CommandList } from "@/components/ui/command"
import { FILTER_BOX, FILTER_BOX_ON, META, POP, POP_SEARCH, SELECT_TRIGGER } from "@/components/ui/menu-tokens"
import { NoResults } from "@/components/ui/menu-states"

export interface SearchableOption {
  value: string
  label: string
  /** Muted text after the label ("Counsellor · Kathmandu"). Also searched. */
  secondary?: string
  /** 16px leading icon or avatar. */
  icon?: React.ReactNode
  disabled?: boolean
  /** Group heading; options with the same group are listed together, in first-seen order. */
  group?: string
}

export interface SearchableFooterAction {
  label: string
  icon?: React.ReactNode
  onSelect: () => void
}

interface CommonProps {
  options: SearchableOption[]
  placeholder?: string
  searchPlaceholder?: string
  /** Search row on by default for every list; pass false to hide it. */
  searchable?: boolean
  footerAction?: SearchableFooterAction
  disabled?: boolean
  id?: string
  className?: string
  "aria-label"?: string
  "aria-invalid"?: boolean
  /** What the trigger shows for the picks (single or multiple). Default: the label, or the labels joined / "N selected" past 2. */
  summarize?: (selected: SearchableOption[]) => string
}

type SingleProps = CommonProps & {
  multiple?: false
  value: string
  onValueChange: (value: string) => void
}
type MultiProps = CommonProps & {
  multiple: true
  value: string[]
  onValueChange: (value: string[]) => void
}
export type SearchableSelectProps = SingleProps | MultiProps

export function SearchableSelect(props: SearchableSelectProps) {
  const { options, placeholder = "Select…", searchPlaceholder = "Search…", footerAction, disabled, id, className, summarize } = props
  const multiple = props.multiple === true
  const selectedValues: string[] = multiple ? (props.value as string[]) : props.value ? [props.value as string] : []
  const [open, setOpen] = React.useState(false)
  const [query, setQuery] = React.useState("")
  const [highlight, setHighlight] = React.useState("")
  const listRef = React.useRef<HTMLDivElement>(null)
  const triggerRef = React.useRef<HTMLButtonElement>(null)
  // Attio-consistent: every dropdown searches, whatever the list length (pass searchable={false} to opt out).
  const showSearch = props.searchable ?? true

  const needle = query.trim().toLowerCase()
  const filtered = React.useMemo(
    () =>
      needle
        ? options.filter((o) => o.label.toLowerCase().includes(needle) || (o.secondary ?? "").toLowerCase().includes(needle))
        : options,
    [options, needle],
  )

  const groups = React.useMemo(() => {
    const order: string[] = []
    const byGroup = new Map<string, SearchableOption[]>()
    for (const o of filtered) {
      const g = o.group ?? ""
      if (!byGroup.has(g)) {
        byGroup.set(g, [])
        order.push(g)
      }
      byGroup.get(g)!.push(o)
    }
    return order.map((g) => ({ heading: g, items: byGroup.get(g)! }))
  }, [filtered])

  // Opening: clear the search, start the highlight on the selected item (else the first enabled one).
  const onOpenChange = (next: boolean) => {
    setOpen(next)
    if (next) {
      setQuery("")
      const sel = options.find((o) => selectedValues.includes(o.value) && !o.disabled)
      setHighlight(sel?.value ?? options.find((o) => !o.disabled)?.value ?? "")
    }
  }
  // Typing: highlight follows the first match.
  React.useEffect(() => {
    if (!open) return
    const first = filtered.find((o) => !o.disabled)
    if (needle && first) setHighlight(first.value)
  }, [needle, open, filtered])

  const pick = (value: string) => {
    if (multiple) {
      const cur = props.value as string[]
      ;(props.onValueChange as (v: string[]) => void)(cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value])
    } else {
      ;(props.onValueChange as (v: string) => void)(value)
      setOpen(false)
    }
  }

  const selectedOptions = selectedValues.map((v) => options.find((o) => o.value === v)).filter((o): o is SearchableOption => !!o)
  let triggerText: React.ReactNode
  if (selectedOptions.length === 0) {
    triggerText = null
  } else if (multiple) {
    triggerText = summarize
      ? summarize(selectedOptions)
      : selectedOptions.length <= 2
        ? selectedOptions.map((o) => o.label).join(", ")
        : `${selectedOptions.length} selected`
  } else if (summarize) {
    triggerText = summarize(selectedOptions)
  } else {
    const o = selectedOptions[0]
    triggerText = (
      <span className="flex min-w-0 items-center gap-2">
        {o.icon}
        <span className="truncate">{o.label}</span>
      </span>
    )
  }
  const listId = React.useId()
  // "No {noun} match" — the noun comes from the search placeholder ("Search universities…"), else "matches".
  const noun = /^search\s+(.+?)[….]*$/i.exec(searchPlaceholder)?.[1]?.trim().toLowerCase() || "options"

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild disabled={disabled}>
        <button
          ref={triggerRef}
          type="button"
          id={id}
          role="combobox"
          aria-expanded={open}
          aria-haspopup="listbox"
          aria-controls={open ? listId : undefined}
          aria-label={props["aria-label"]}
          aria-invalid={props["aria-invalid"]}
          data-slot="select-trigger"
          data-placeholder={selectedOptions.length === 0 ? "" : undefined}
          className={cn(SELECT_TRIGGER, "w-full", className)}
        >
          <span className="min-w-0 flex-1 truncate">{selectedOptions.length === 0 ? placeholder : triggerText}</span>
          <CaretUpDownIcon className="size-[14px] text-black/[.40]" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={4}
        className={cn(POP, "w-(--radix-popover-trigger-width) min-w-[200px] overflow-hidden outline-none ring-0 focus:outline-none focus-visible:outline-none")}
        onOpenAutoFocus={(e) => {
          // Without a search input, focus the list root so the arrow keys work.
          if (!showSearch) {
            e.preventDefault()
            listRef.current?.focus()
          }
        }}
        onCloseAutoFocus={(e) => {
          // Esc / pick / Tab: focus always returns to the trigger.
          e.preventDefault()
          triggerRef.current?.focus()
        }}
        onKeyDown={(e) => {
          if (e.key === "Tab") setOpen(false)
        }}
      >
        <Command
          shouldFilter={false}
          value={highlight}
          onValueChange={setHighlight}
          className="bg-transparent outline-none focus:outline-none focus-visible:outline-none focus-visible:ring-0"
          ref={listRef as never}
          tabIndex={-1}
        >
          {showSearch && (
            <div className={POP_SEARCH}>
              <MagnifyingGlassIcon className="size-[15px] shrink-0" aria-hidden />
              <CommandPrimitive.Input
                value={query}
                onValueChange={setQuery}
                placeholder={searchPlaceholder}
                aria-label={searchPlaceholder}
                className="h-full min-w-0 flex-1 bg-transparent text-[14px] text-ds-ink outline-none placeholder:text-black/[.40]"
              />
            </div>
          )}
          <CommandList id={listId} role="listbox" aria-multiselectable={multiple || undefined} className="max-h-[260px] p-0">
            {filtered.length === 0 ? (
              needle ? (
                <NoResults plural={noun} query={query} onClear={() => setQuery("")} />
              ) : (
                <div className="px-2 py-6 text-center text-[13px] text-black/[.56]">Nothing to choose from</div>
              )
            ) : (
              groups.map((g) => {
                const rows = g.items.map((o) => {
                  const on = selectedValues.includes(o.value)
                  return (
                    <CommandItem
                      key={o.value}
                      value={o.value}
                      role="option"
                      aria-selected={on}
                      disabled={o.disabled}
                      onSelect={() => pick(o.value)}
                      className={cn(
                        "gap-[9px] px-2.5 text-[14px] font-normal text-black/[.63] data-[selected=true]:bg-black/[.04] data-[selected=true]:text-ds-ink data-[disabled=true]:text-black/[.40] data-[disabled=true]:opacity-100 max-sm:min-h-11 max-sm:text-[16px]",
                        on && "font-medium text-ds-ink",
                      )}
                    >
                      {multiple && (
                        <span aria-hidden="true" data-filter-box data-on={on} className={cn(FILTER_BOX, on && FILTER_BOX_ON)}>
                          {on && (
                            <svg viewBox="0 0 10 10" className="size-[10px] text-white" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                              <path d="M2 5.2 4.1 7.3 8 2.9" />
                            </svg>
                          )}
                        </span>
                      )}
                      {o.icon}
                      <span className="min-w-0 truncate">{o.label}</span>
                      {o.secondary && <span className={cn(META, "shrink-0")}>{o.secondary}</span>}
                      {!multiple && (
                        <span className="ml-auto flex size-[14px] shrink-0 items-center justify-center">
                          {on && <CheckIcon className="size-[14px] text-ds-ink" aria-hidden />}
                        </span>
                      )}
                    </CommandItem>
                  )
                })
                return g.heading ? (
                  <CommandGroup key={g.heading} heading={g.heading} className={cn("p-0", "[&_[cmdk-group-heading]]:px-2.5 [&_[cmdk-group-heading]]:pt-1.5 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:text-[12px] [&_[cmdk-group-heading]]:text-black/[.56]")}>
                    {rows}
                  </CommandGroup>
                ) : (
                  <React.Fragment key="__ungrouped">{rows}</React.Fragment>
                )
              })
            )}
          </CommandList>
          {footerAction && (
            <div className="border-t border-black/[.06] p-1">
              <button
                type="button"
                onClick={() => {
                  setOpen(false)
                  footerAction.onSelect()
                }}
                className="flex h-8 w-full items-center gap-2 rounded-[8px] px-2.5 text-left text-[14px] leading-5 text-black/[.63] outline-none hover:bg-black/[.04] hover:text-ds-ink focus-visible:bg-black/[.04] [&_svg]:size-4 [&_svg]:text-black/[.56]"
              >
                {footerAction.icon}
                {footerAction.label}
              </button>
            </div>
          )}
        </Command>
      </PopoverContent>
    </Popover>
  )
}
