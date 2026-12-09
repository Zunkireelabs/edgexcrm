"use client";

// What opens after a field is picked, or when a chip's field/value is clicked:
//   - a pick-list field (Stage, Assigned to, Source …) -> the checkbox "Pick values" panel,
//     applied live (each tick updates the chip; nothing is saved until "Save as view")
//   - any other field (text, date, number …)            -> the existing operator + value editor
//     with its Apply button (reused unchanged: same schema validation as the URL round-trip)

import { useEffect, useMemo, useState } from "react";
import { FilterConditionEditor } from "@/components/filters/filter-condition-editor";
import { newConditionForField } from "@/components/filters/condition-defaults";
import type { FilterOption } from "@/components/ui/filter-dropdown";
import type { SuggestGroup } from "@/components/ui/suggest-input";
import type { FieldDef, FilterCondition, FilterTree } from "@/lib/filters/types";
import { conditionForPickedValues, isOptionField, selectedValues, toggleValue } from "./chip-parts";
import { toOptionRows, type CountSources } from "./option-view";
import { ValuesPanel } from "./panels";
import { findCondition, removeCondition, upsertCondition } from "./tree-edit";

/** Lazily supplies per-option counts that never ride in the option labels (e.g. Stage). */
export interface CountLoader {
  supports(fieldKey: string): boolean;
  load(fieldKey: string, signal: AbortSignal): Promise<ReadonlyMap<string, number> | null>;
}

/**
 * EDGEX-228: lazily supplies "suggestions as you type" for a free-text field (Applications University /
 * Program). Loaded only when that field's value box opens, like CountLoader. A field it doesn't support
 * keeps the plain text box.
 */
export interface SuggestionLoader {
  supports(fieldKey: string): boolean;
  load(fieldKey: string, signal: AbortSignal): Promise<SuggestGroup[]>;
}

/** Everything the popovers need that comes from leads-table (kept as one object to avoid prop sprawl). */
export interface OptionContext {
  getOptions: (field: FieldDef) => FilterOption[];
  countSources: CountSources;
  countLoader?: CountLoader;
  /** Dot colours that live outside the option (a lead list's own colour), keyed field -> value -> colour. */
  optionColors?: Record<string, ReadonlyMap<string, string>>;
  suggestionLoader?: SuggestionLoader;
}

export interface ConditionBodyProps {
  field: FieldDef;
  /** Existing condition's id, or a fresh id when this is a new chip. */
  conditionId: string;
  tree: FilterTree;
  onChange: (tree: FilterTree) => void;
  /** Close the popover (Apply on the generic editor). */
  onDone: () => void;
  ctx: OptionContext;
  /** False once the tree is at its condition cap, so a NEW chip can't be added. */
  canAdd: boolean;
  /** Start the generic editor from this condition instead of the saved one (operator change that needs a value). */
  initial?: FilterCondition;
  /** Back to the field list (only when the panel was opened from it). */
  onBack?: () => void;
}

export function ConditionBody({ field, conditionId, tree, onChange, onDone, ctx, canAdd, initial, onBack }: ConditionBodyProps) {
  const options = ctx.getOptions(field);
  const existing = findCondition(tree, conditionId);

  // Lazy per-option counts (only for fields the host can count scope-correctly).
  const [loaded, setLoaded] = useState<{ key: string; map: ReadonlyMap<string, number> | null } | null>(null);
  const loader = ctx.countLoader;
  useEffect(() => {
    if (!loader?.supports(field.key)) return;
    const controller = new AbortController();
    loader
      .load(field.key, controller.signal)
      .then((map) => {
        if (!controller.signal.aborted) setLoaded({ key: field.key, map });
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoaded({ key: field.key, map: null });
      });
    return () => controller.abort();
  }, [loader, field.key]);

  const wantsLoaded = !!loader?.supports(field.key);
  const countsLoading = wantsLoaded && loaded?.key !== field.key;
  const extraCounts = loaded?.key === field.key ? loaded.map : null;

  // Typed-value suggestions (text fields only). [] while loading or on failure: the box still takes free text.
  const suggester = field.type === "text" && ctx.suggestionLoader?.supports(field.key) ? ctx.suggestionLoader : undefined;
  const [suggested, setSuggested] = useState<{ key: string; groups: SuggestGroup[] } | null>(null);
  useEffect(() => {
    if (!suggester) return;
    const controller = new AbortController();
    suggester
      .load(field.key, controller.signal)
      .then((groups) => {
        if (!controller.signal.aborted) setSuggested({ key: field.key, groups });
      })
      .catch(() => {
        if (!controller.signal.aborted) setSuggested({ key: field.key, groups: [] });
      });
    return () => controller.abort();
  }, [suggester, field.key]);
  const suggestions = suggester ? (suggested?.key === field.key ? suggested.groups : []) : undefined;

  const rows = useMemo(
    () => toOptionRows(field.key, options, ctx.countSources, extraCounts, ctx.optionColors?.[field.key]),
    [field.key, options, ctx.countSources, extraCounts, ctx.optionColors],
  );

  if (isOptionField(field, options) && !initial) {
    const selected = selectedValues(existing);
    const negate = existing?.op === "is_none_of" || existing?.op === "is_not";
    return (
      <ValuesPanel
        field={field}
        rows={rows}
        selected={selected}
        countsLoading={countsLoading}
        onBack={onBack}
        onDone={onDone}
        onClear={() => onChange(removeCondition(tree, conditionId))}
        onToggle={(value) => {
          if (!existing && !canAdd) return;
          const next = conditionForPickedValues({ id: conditionId, field: field.key }, toggleValue(selected, value), negate);
          onChange(next ? upsertCondition(tree, next) : removeCondition(tree, conditionId));
        }}
      />
    );
  }

  return (
    <GenericEditor
      key={initial ? "initial" : "saved"}
      field={field}
      conditionId={conditionId}
      tree={tree}
      onChange={onChange}
      onDone={onDone}
      options={rows.map((r) => ({ value: r.value, label: r.label, color: r.color }))}
      initial={initial}
      canAdd={canAdd}
      suggestions={suggestions}
    />
  );
}

function GenericEditor({
  field,
  conditionId,
  tree,
  onChange,
  onDone,
  options,
  initial,
  canAdd,
  suggestions,
}: {
  field: FieldDef;
  conditionId: string;
  tree: FilterTree;
  onChange: (tree: FilterTree) => void;
  onDone: () => void;
  options: FilterOption[];
  initial?: FilterCondition;
  canAdd: boolean;
  suggestions?: SuggestGroup[];
}) {
  const existing = findCondition(tree, conditionId);
  const [draft, setDraft] = useState<FilterCondition>(
    () => initial ?? existing ?? { ...newConditionForField(field, { suggests: suggestions !== undefined }), id: conditionId },
  );
  return (
    <FilterConditionEditor
      field={field}
      condition={draft}
      options={options}
      onChange={setDraft}
      suggestions={suggestions}
      widthClass="w-[340px]"
      onCancel={onDone}
      onApply={() => {
        if (!existing && !canAdd) return;
        onChange(upsertCondition(tree, draft));
        onDone();
      }}
    />
  );
}
