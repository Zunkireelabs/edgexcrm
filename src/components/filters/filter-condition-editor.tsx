"use client";

// The operator + value screen — reached after a field is chosen (either fresh,
// from FilterFieldPicker, or by clicking an existing chip to edit it in place).

import { CaretLeftIcon } from "@/components/icons";
import { cn } from "@/lib/utils";
import { FieldIcon } from "./toolbar/field-icon";
import type { FieldDef, FilterCondition, FilterOperator, FilterValue } from "@/lib/filters/types";
import type { FilterOption } from "@/components/ui/filter-dropdown";
import type { SuggestGroup } from "@/components/ui/suggest-input";
import { conditionSchema } from "@/lib/filters/schema";
import { FilterOperatorPicker } from "./filter-operator-picker";
import { FilterValueEditor } from "./filter-value-editor";
import { reshapeValueForOperator } from "./condition-defaults";
import { resolvePrefixLabel } from "./chip-label";

export interface FilterConditionEditorProps {
  field: FieldDef;
  condition: FilterCondition;
  options: FilterOption[];
  onChange: (condition: FilterCondition) => void;
  onApply: () => void;
  // Only supplied by the "+ Add filter" flow (AddFilterButton), which has an
  // actual field list to return to. Editing an existing chip (FilterChip)
  // never passes this — there's no list to go back to from there, the field
  // is already fixed. When present, the field label becomes a clickable
  // "‹ Field" back-navigation header instead of plain text.
  onBack?: () => void;
  /** EDGEX-228: typed-value suggestions for a text field (see FilterValueEditor). */
  suggestions?: SuggestGroup[];
  /** Cancel link in the footer (closes without applying). Omitted = no Cancel button. */
  onCancel?: () => void;
  /** Container width class. The toolbar popover passes w-[340px]; the old bar keeps its own. */
  widthClass?: string;
}

export function FilterConditionEditor({ field, condition, options, onChange, onApply, onBack, suggestions, onCancel, widthClass = "w-72" }: FilterConditionEditorProps) {
  function handleOperatorChange(nextOp: FilterOperator) {
    onChange({ ...condition, op: nextOp, value: reshapeValueForOperator(field, condition.op, nextOp, condition.value) });
  }

  function handleValueChange(nextValue: FilterValue | undefined) {
    onChange({ ...condition, value: nextValue });
  }

  // Same schema the URL round-trip (serialize.ts -> decodeFilterTree) already
  // validates against — reused, not re-derived, so "what Apply allows" and
  // "what actually survives the URL" can never drift apart. Without this, an
  // empty text value / zero-selection multi-select / incomplete date range
  // sails through Apply, then fails validation the moment it round-trips
  // through the URL — and a validation failure resets the WHOLE filter tree,
  // not just this one condition (see use-advanced-filters.ts's degrade path).
  const isValid = conditionSchema.safeParse(condition).success;
  // Same per-value prefix used by the chip itself (resolvePrefixLabel) — so
  // reopening a "Leads Organize: New Leads (Unrouted)" chip shows that same
  // heading here, not the shared field's generic "Stage" label. Falls back to
  // field.label whenever the option carries no groupLabel (every field except
  // the email-blast composer's Stage/Leads Organize/Archive/Delete split).
  const headingLabel = resolvePrefixLabel(field, condition, options);

  const title = (
    <>
      <FieldIcon field={field} className="size-[15px] shrink-0 text-black/[.56]" />
      <span className="truncate">{headingLabel}</span>
    </>
  );

  return (
    <div
      data-testid="filter-condition-editor"
      className={cn("flex flex-col gap-2.5 p-3", widthClass)}
      // Enter in a text/number/date box applies (only when the condition is valid).
      onKeyDown={(e) => {
        if (e.key === "Enter" && !e.defaultPrevented && (e.target as HTMLElement).tagName === "INPUT" && !(e.target as HTMLElement).closest('[role="listbox"],[cmdk-root]') && isValid) {
          e.preventDefault();
          onApply();
        }
      }}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-2">
        {onBack ? (
          <button type="button" onClick={onBack} className="flex min-w-0 items-center gap-1.5 text-[13.5px] font-semibold text-ds-ink hover:text-black/[.75]">
            <CaretLeftIcon className="size-3.5 shrink-0 text-black/[.56]" />
            {title}
          </button>
        ) : (
          <p className="flex min-w-0 items-center gap-1.5 text-[13.5px] font-semibold text-ds-ink">{title}</p>
        )}
        <FilterOperatorPicker field={field} value={condition.op} onChange={handleOperatorChange} />
      </div>
      <FilterValueEditor field={field} op={condition.op} value={condition.value} options={options} onChange={handleValueChange} suggestions={suggestions} />
      <div className="flex items-center justify-end gap-1.5 pt-1">
        {onCancel && (
          <button type="button" onClick={onCancel} className="h-7 rounded-[8px] px-2.5 text-[12.5px] font-medium text-black/[.63] hover:bg-black/[.04] hover:text-ds-ink">
            Cancel
          </button>
        )}
        <button
          type="button"
          onClick={onApply}
          disabled={!isValid}
          data-testid="filter-apply"
          className={cn(
            "h-7 rounded-[8px] px-3 text-[12.5px] font-medium transition-colors disabled:cursor-not-allowed",
            isValid ? "bg-[#266df0] text-white hover:bg-[#1f5fd8]" : "bg-[#f0f1f2] text-black/[.38]",
          )}
        >
          Apply
        </button>
      </div>
    </div>
  );
}
