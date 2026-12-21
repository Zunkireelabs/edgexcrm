"use client";

import { Input } from "@/components/ui/input";
import type { TemplateBrand, TemplateFacts } from "../lib/render";
import type { TemplateState } from "../lib/state";
import { TemplateLiveEmail } from "./template-live-email";

/** The middle of the New email pop-up for a no-reply email: just the live email (editable words) using the full width. The templates live in the floating marketplace panel. */
export function TemplateComposeBody({
  state, setState, brand, facts, values, senderName,
}: {
  state: TemplateState;
  setState: (updater: (s: TemplateState) => TemplateState) => void;
  brand: TemplateBrand;
  facts: TemplateFacts;
  values: Record<string, string | null | undefined>;
  senderName: string | null;
}) {
  const patch = (p: Partial<TemplateState>) => setState((s) => ({ ...s, ...p }));
  return (
    <div className="flex min-h-[320px] min-w-0 flex-1 flex-col gap-2" data-testid="template-compose-body">
      <TemplateLiveEmail state={state} onChange={patch} brand={brand} facts={facts} values={values} senderName={senderName} />
      {state.ctaLabel.trim() && (
        <div className="flex shrink-0 items-center gap-2">
          <label htmlFor="template-cta-url" className="shrink-0 text-xs text-muted-foreground">Button link</label>
          <Input
            id="template-cta-url" value={state.ctaUrl} placeholder="https://… (no link, no button)"
            onChange={(e) => patch({ ctaUrl: e.target.value, edited: true })} className="h-8"
          />
        </div>
      )}
    </div>
  );
}
