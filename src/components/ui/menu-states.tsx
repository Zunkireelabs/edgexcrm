// Empty / loading blocks shared by the filter panels and the pick-one dropdowns (EDGEX-236).
// One copy: filters/toolbar/panels.tsx and ui/searchable-select.tsx both import from here.

/** `No {plural} match "{q}"` + hint + an outline "Clear search" button. */
export function NoResults({ plural, query, onClear }: { plural: string; query: string; onClear: () => void }) {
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
