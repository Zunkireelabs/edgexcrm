"use client";

import { useMemo } from "react";
import { cn } from "@/lib/utils";
import { Thumb } from "@/industries/education-consultancy/features/email-templates/components/template-marketplace";
import { renderTemplateEmail, type TemplateBrand } from "@/industries/education-consultancy/features/email-templates/lib/render";
import { renderInputOf, type TemplateState } from "@/industries/education-consultancy/features/email-templates/lib/state";
import { DESIGNS, type DesignId } from "@/industries/education-consultancy/features/email-templates/lib/templates";

const card = (on: boolean) =>
  cn(
    "flex flex-col overflow-hidden rounded-xl border bg-white text-left outline-none focus-visible:ring-2 focus-visible:ring-[#2A3FC7]",
    on ? "border-[#2A3FC7] ring-2 ring-[#2A3FC7]" : "hover:border-[#2A3FC7]/50",
  );

/** The five ready-made designs, each drawn with the current words, and Own HTML. */
export function DesignPicker({
  value, onPick, words, brand, disabled,
}: {
  value: DesignId | "html";
  onPick: (design: DesignId | "html") => void;
  words: TemplateState;
  brand: TemplateBrand | null;
  disabled?: boolean;
}) {
  const thumbs = useMemo(
    () =>
      brand
        ? DESIGNS.map((d) => renderTemplateEmail(renderInputOf({ ...words, design: d.id }, { brand, facts: {}, values: { first_name: "there", company: brand.name }, senderName: null })).html)
        : [],
    // Redrawn when the words are replaced or a field loses focus (rev), not on every key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [words.rev, brand?.name, brand?.logoUrl, brand?.color],
  );
  return (
    <div className="@container">
    <div role="group" aria-label="Design" className="grid grid-cols-3 gap-2 @min-[600px]:grid-cols-6">
      {DESIGNS.map((d, i) => (
        <button key={d.id} type="button" disabled={disabled} aria-pressed={value === d.id} onClick={() => onPick(d.id)} className={card(value === d.id)}>
          <Thumb html={thumbs[i] ?? ""} label={`${d.name} design`} height={96} />
          <span className="border-t px-2 py-1.5 text-xs font-medium">{d.name}</span>
        </button>
      ))}
      <button type="button" disabled={disabled} aria-pressed={value === "html"} onClick={() => onPick("html")} className={card(value === "html")}>
        <span aria-hidden className="flex h-[96px] items-center justify-center bg-[#F3F4F7] font-mono text-xs text-muted-foreground">&lt;html&gt;</span>
        <span className="border-t px-2 py-1.5 text-xs font-medium">Own HTML</span>
      </button>
    </div>
    </div>
  );
}
