"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { renderTemplateEmail, type TemplateBrand, type TemplateFacts } from "../lib/render";
import { renderInputOf, stateFromReady, type TemplateState } from "../lib/state";
import { CATEGORIES, DESIGNS, READY_EMAILS, type DesignId, type EmailCategory, type ReadyEmail } from "../lib/templates";

const FRAME_W = 640; // the email is drawn at this width, then scaled down into the card

/** A real, scaled-down preview of one email in one design (the same renderer as the send). */
function Thumb({ html, label }: { html: string; label: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.55);
  // Scale the 640px-wide email to the card's width, whatever the panel width is (400px, 340px or the side sheet).
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => { if (el.clientWidth > 0) setScale(el.clientWidth / FRAME_W); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={box} className="relative h-[170px] w-full overflow-hidden rounded-md border bg-white">
      <iframe
        title={label} srcDoc={html} sandbox="" tabIndex={-1} aria-hidden loading="lazy" scrolling="no"
        style={{ width: FRAME_W, height: 700, border: 0, transform: `scale(${scale})`, transformOrigin: "top left", pointerEvents: "none" }}
      />
    </div>
  );
}

/** The gallery: "Ready emails" and "Designs" tabs, category chips, cards that lift on hover and show Preview / Use this. */
export function TemplateGallery({
  state, brand, facts, values, counsellorName, onUseEmail, onUseDesign, onPreview,
}: {
  state: TemplateState;
  brand: TemplateBrand;
  facts: TemplateFacts;
  values: Record<string, string | null | undefined>;
  counsellorName: string | null;
  onUseEmail: (e: ReadyEmail) => void;
  onUseDesign: (d: DesignId) => void;
  onPreview: (s: TemplateState) => void;
}) {
  const [tab, setTab] = useState<"emails" | "designs">("emails");
  const [cat, setCat] = useState<"All" | EmailCategory>("All");

  const render = (s: TemplateState) => renderTemplateEmail(renderInputOf(s, { brand, facts, values, counsellorName })).html;
  const emails = useMemo(() => READY_EMAILS.filter((e) => cat === "All" || e.category === cat), [cat]);

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="template-gallery">
      <div role="tablist" aria-label="Templates" className="flex shrink-0 gap-1 border-b px-3 pt-2">
        {(["emails", "designs"] as const).map((t) => (
          <button
            key={t} role="tab" type="button" aria-selected={tab === t} onClick={() => setTab(t)}
            className={cn("rounded-t-md px-3 py-1.5 text-sm font-medium", tab === t ? "border-b-2 border-foreground text-foreground" : "text-muted-foreground hover:text-foreground")}
          >
            {t === "emails" ? "Ready emails" : "Designs"}
          </button>
        ))}
      </div>

      {tab === "emails" && (
        <div className="flex shrink-0 flex-wrap gap-1.5 px-3 pt-3">
          {CATEGORIES.map((c) => (
            <button
              key={c} type="button" aria-pressed={cat === c} onClick={() => setCat(c)}
              className={cn("rounded-full border px-2.5 py-0.5 text-xs", cat === c ? "bg-foreground text-background" : "text-muted-foreground hover:text-foreground")}
            >
              {c}
            </button>
          ))}
        </div>
      )}

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {tab === "emails"
          ? emails.map((e) => {
              const s = stateFromReady(e, state.design);
              return (
                <div key={e.id} data-testid={`ready-${e.id}`} className={cn("group rounded-lg border p-2 transition hover:-translate-y-0.5 hover:shadow-md", state.emailId === e.id && "ring-2 ring-foreground/70")}>
                  <Thumb html={render(s)} label={e.name} />
                  <div className="mt-2 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-medium">{e.name}</div>
                      <div className="text-xs text-muted-foreground">{e.desc}</div>
                    </div>
                    <div className="flex shrink-0 gap-1 opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100 max-[1023px]:opacity-100">
                      <button type="button" className="rounded border px-2 py-0.5 text-xs hover:bg-muted" onClick={() => onPreview(s)}>Preview</button>
                      <button type="button" className="rounded bg-foreground px-2 py-0.5 text-xs text-background" onClick={() => onUseEmail(e)}>Use this</button>
                    </div>
                  </div>
                </div>
              );
            })
          : DESIGNS.map((d) => {
              const s: TemplateState = { ...state, design: d.id };
              return (
                <div key={d.id} data-testid={`design-${d.id}`} className={cn("group rounded-lg border p-2 transition hover:-translate-y-0.5 hover:shadow-md", state.design === d.id && "ring-2 ring-foreground/70")}>
                  <Thumb html={render(s)} label={d.name} />
                  <div className="mt-2 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-sm font-medium">{d.name}</div>
                      <div className="text-xs text-muted-foreground">{d.desc} <span className="italic">Best for: {d.best}</span></div>
                    </div>
                    <div className="flex shrink-0 gap-1 opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100 max-[1023px]:opacity-100">
                      <button type="button" className="rounded border px-2 py-0.5 text-xs hover:bg-muted" onClick={() => onPreview(s)}>Preview</button>
                      <button type="button" className="rounded bg-foreground px-2 py-0.5 text-xs text-background" onClick={() => onUseDesign(d.id)}>Use this</button>
                    </div>
                  </div>
                </div>
              );
            })}
      </div>
    </div>
  );
}
