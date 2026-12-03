"use client";

import { useEffect, useMemo, useRef } from "react";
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
  state, onChange, brand, facts, values, senderName,
}: {
  state: TemplateState;
  onChange: (patch: Partial<TemplateState>) => void;
  brand: TemplateBrand;
  facts: TemplateFacts;
  /** The lead's {{placeholder}} values: shown in the chips while writing (the words keep the token). */
  values: Record<string, string | null | undefined>;
  senderName: string | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // The DOM is redrawn only for changes from OUTSIDE (rev, design, ready email, link, brand): never while typing, so the cursor stays put.
  // brand / facts are new objects on every render of the pop-up: key on their VALUES so typing never redraws the email.
  const outsideKey = JSON.stringify([brand, facts, senderName, values]);
  /* eslint-disable react-hooks/exhaustive-deps */
  const html = useMemo(() => {
    // values left empty on purpose: the words keep their {{placeholders}}, shown as chips.
    const out = renderTemplateEmail(renderInputOf(state, { brand, facts, values: {}, senderName, editable: true }));
    return chipify(out.html.replace(/^[\s\S]*<body[^>]*>/i, "").replace(/<\/body>[\s\S]*$/i, ""), values);
  }, [state.rev, state.design, state.emailId, state.ctaUrl, outsideKey]);
  /* eslint-enable react-hooks/exhaustive-deps */

  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  /** Reads the edited words back into the state. `redraw` (blur) also redraws the email from them; typing never does. */
  const read = (redraw: boolean) => {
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
    if (Object.keys(patch).length > 0) onChange({ ...patch, edited: true, ...(redraw ? { rev: state.rev + 1 } : {}) });
  };

  // React 19 resets innerHTML whenever this OBJECT changes identity, even with the same string: keep it stable while typing.
  const innerHtml = useMemo(() => ({ __html: html }), [html]);
  return (
    <>
      {/* Scoped reset: the app's CSS must not change how the email looks (see lib/live-email-css.ts). */}
      <style>{LIVE_EMAIL_RESET_CSS}</style>
      <div
        ref={ref}
        data-testid="template-live-email"
        onInput={() => { if (timer.current) clearTimeout(timer.current); timer.current = setTimeout(() => read(false), 150); }}
      onBlur={() => { if (timer.current) clearTimeout(timer.current); read(true); }}
        className={`${LIVE_EMAIL_CLASS} min-h-0 flex-1 overflow-y-auto rounded-md border bg-[#F3F4F7]`}
        dangerouslySetInnerHTML={innerHtml}
      />
    </>
  );
}
