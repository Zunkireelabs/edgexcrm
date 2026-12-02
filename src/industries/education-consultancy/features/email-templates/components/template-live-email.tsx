"use client";

import { useMemo, useRef } from "react";
import { renderTemplateEmail } from "../lib/render";
import { chipify, renderInputOf, unchip, type TemplateState } from "../lib/state";
import type { TemplateBrand, TemplateFacts } from "../lib/render";
import { LIVE_EMAIL_CLASS, LIVE_EMAIL_RESET_CSS } from "../lib/live-email-css";

/**
 * The email itself, drawn by the same renderer as the Preview and the send, with the words editable in place (eyebrow, heading,
 * message, button text, sign-off). {{placeholders}} show as blue chips. Edits are read back when a field loses focus, so the cursor
 * never jumps while typing. This is the ONLY scrolling area on the left of the pop-up.
 */
export function TemplateLiveEmail({
  state, onChange, brand, facts, counsellorName,
}: {
  state: TemplateState;
  onChange: (patch: Partial<TemplateState>) => void;
  brand: TemplateBrand;
  facts: TemplateFacts;
  counsellorName: string | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const html = useMemo(() => {
    // values left empty on purpose: the words keep their {{placeholders}}, shown as chips.
    const out = renderTemplateEmail(renderInputOf(state, { brand, facts, values: {}, counsellorName, editable: true }));
    return chipify(out.html.replace(/^[\s\S]*<body[^>]*>/i, "").replace(/<\/body>[\s\S]*$/i, ""));
  }, [state, brand, facts, counsellorName]);

  const read = () => {
    const root = ref.current;
    if (!root) return;
    const patch: Partial<TemplateState> = {};
    const text = (f: string) => {
      const el = root.querySelector<HTMLElement>(`[data-edit="${f}"]`);
      return el ? unchip(el.innerHTML).replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").trim() : null;
    };
    const eyebrow = text("eyebrow"), heading = text("heading"), cta = text("cta"), signoff = text("signoff");
    if (eyebrow !== null && eyebrow !== state.eyebrow) patch.eyebrow = eyebrow;
    if (heading !== null && heading !== state.heading) patch.heading = heading;
    if (cta !== null && cta !== state.ctaLabel) patch.ctaLabel = cta;
    if (signoff !== null && signoff !== state.signoff) patch.signoff = signoff;
    const body = root.querySelector<HTMLElement>('[data-edit="body"]');
    if (body) {
      const b = unchip(body.innerHTML);
      if (b !== state.bodyHtml) patch.bodyHtml = b;
    }
    if (Object.keys(patch).length > 0) onChange({ ...patch, edited: true });
  };

  return (
    <>
      {/* Scoped reset: the app's CSS must not change how the email looks (see lib/live-email-css.ts). */}
      <style>{LIVE_EMAIL_RESET_CSS}</style>
      <div
        ref={ref}
        data-testid="template-live-email"
        onBlur={read}
        className={`${LIVE_EMAIL_CLASS} min-h-0 flex-1 overflow-y-auto rounded-md border bg-[#F3F4F7]`}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    </>
  );
}
