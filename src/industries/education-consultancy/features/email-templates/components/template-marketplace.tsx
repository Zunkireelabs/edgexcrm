"use client";

import { DIALOG_CARD, DIALOG_SHELL } from "@/components/ui/dialog-shell";
import { useEffect, useMemo, useRef, useState } from "react";
import { MagnifyingGlassIcon, XIcon } from "@/components/icons";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { ComposeEmailPreviewDialog } from "@/industries/_shared/features/email/components/compose-email-preview-dialog";
import { cn } from "@/lib/utils";
import { fillPlaceholders, renderTemplateEmail, type TemplateBrand, type TemplateFacts } from "../lib/render";
import { renderInputOf, stateFromReady, type TemplateState } from "../lib/state";
import { CATEGORIES, DESIGNS, READY_EMAILS, readyEmail, type DesignId, type EmailCategory, type ReadyEmail } from "../lib/templates";

const FRAME_W = 640; // the email is drawn at this width, then scaled to the card's width

/** A real preview of one email in one design (the same renderer as the send), scaled to the card width. */
export function Thumb({ html, label, height = 210 }: { html: string; label: string; height?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.6);
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => { if (el.clientWidth > 0) setScale(el.clientWidth / FRAME_W); });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return (
    <div ref={box} style={{ height }} className="relative w-full overflow-hidden rounded-t-[11px] bg-[#F3F4F7]">
      <iframe
        title={label} srcDoc={html} sandbox="" tabIndex={-1} aria-hidden loading="lazy" scrolling="no"
        style={{ width: FRAME_W, height: 760, border: 0, transform: `scale(${scale})`, transformOrigin: "top left", pointerEvents: "none" }}
      />
    </div>
  );
}

interface CardProps {
  testId: string; html: string; label: string; kicker: string; name: string; desc: string; current: boolean;
  onUse: () => void; onPreview: () => void;
}
/** One card per row: big preview, then category · name · description and a Use button; hover/focus lifts it and shows Preview + Use this. */
function Card(p: CardProps) {
  return (
    <div
      data-testid={p.testId}
      className={cn(
        "group relative rounded-xl border bg-white transition duration-150 hover:-translate-y-0.5 hover:shadow-md focus-within:-translate-y-0.5 focus-within:shadow-md",
        p.current && "border-[#2A3FC7] ring-2 ring-[#2A3FC7]",
      )}
    >
      <div className="relative">
        <Thumb html={p.html} label={p.label} />
        {p.current && <span className="absolute right-2 top-2 rounded-full bg-[#2A3FC7] px-2 py-0.5 text-[11px] font-semibold text-white">In use</span>}
        <div className="absolute inset-x-2 bottom-2 flex gap-2 opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100">
          <button type="button" onClick={p.onPreview} className="flex-1 rounded-full bg-white/90 px-3 py-1.5 text-sm font-medium shadow-sm ring-1 ring-black/10 hover:bg-white">Preview</button>
          <button type="button" onClick={p.onUse} className="flex-1 rounded-full bg-white px-3 py-1.5 text-sm font-semibold shadow-sm ring-1 ring-black/10 hover:bg-[#F6F7F9]">Use this</button>
        </div>
      </div>
      <div className="flex items-end justify-between gap-3 border-t px-3.5 py-3">
        <div className="min-w-0">
          <div className="text-[11px] font-semibold text-muted-foreground">{p.kicker}</div>
          <div className="text-sm font-semibold">{p.name}</div>
          <div className="text-xs text-muted-foreground">{p.desc}</div>
        </div>
        <button
          type="button" onClick={p.onUse} disabled={p.current} aria-label={p.current ? `${p.name} is in use` : `Use ${p.name}`}
          className={cn("shrink-0 rounded-full border px-3.5 py-1.5 text-sm font-medium", p.current ? "cursor-default text-muted-foreground" : "hover:bg-muted")}
        >
          {p.current ? "In use" : "Use"}
        </button>
      </div>
    </div>
  );
}

/**
 * The floating "Template marketplace" panel next to the New email pop-up: search, Ready emails / Designs tabs, category chips and ONE
 * card per row. Switching to another ready email after editing asks "Replace your changes?"; switching the design keeps the words.
 */
export function TemplateMarketplace({
  state, setState, setSubject, brand, facts, values, senderName, from, replyTo, onClose,
}: {
  state: TemplateState;
  setState: (updater: (s: TemplateState) => TemplateState) => void;
  setSubject: (s: string) => void;
  brand: TemplateBrand;
  facts: TemplateFacts;
  values: Record<string, string | null | undefined>;
  senderName: string | null;
  from: string;
  replyTo: string | null;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<"emails" | "designs">("emails");
  const [cat, setCat] = useState<"All" | EmailCategory>("All");
  const [query, setQuery] = useState("");
  const [pendingEmail, setPendingEmail] = useState<ReadyEmail | null>(null);
  const [previewState, setPreviewState] = useState<TemplateState | null>(null);

  const render = (s: TemplateState) => renderTemplateEmail(renderInputOf(s, { brand, facts, values, senderName })).html;
  const q = query.trim().toLowerCase();
  const emails = useMemo(
    () => READY_EMAILS.filter((e) => (cat === "All" || e.category === cat) && (!q || `${e.name} ${e.desc} ${e.category}`.toLowerCase().includes(q))),
    [cat, q],
  );
  const designs = useMemo(() => DESIGNS.filter((d) => !q || `${d.name} ${d.desc} ${d.best}`.toLowerCase().includes(q)), [q]);

  const apply = (e: ReadyEmail) => {
    setState((s) => stateFromReady(e, s.design, s.rev + 1));
    if (e.subject) setSubject(e.subject);
    setPendingEmail(null);
  };
  const chooseEmail = (e: ReadyEmail) => (state.edited && e.id !== state.emailId ? setPendingEmail(e) : apply(e));
  const chooseDesign = (d: DesignId) => setState((s) => ({ ...s, design: d }));
  const previewHtml = useMemo(
    () => (previewState ? renderTemplateEmail(renderInputOf(previewState, { brand, facts, values, senderName })).html : ""),
    [previewState, brand, facts, values, senderName],
  );

  return (
    // The SAME two-layer frame as the pop-up (frosted rim + white card with the hairline), so the pair matches exactly.
    <section data-testid="template-marketplace" aria-label="Template marketplace" className={cn(DIALOG_SHELL, "h-full min-h-0")}>
      <div data-testid="template-marketplace-card" className={cn(DIALOG_CARD, "min-h-0 flex-1")}>
      <header className="flex shrink-0 items-start justify-between gap-3 px-5 pb-3 pt-4">
        <div>
          <h2 className="text-base font-semibold">Template marketplace</h2>
          <p className="text-xs text-muted-foreground">Ready emails for every step of the student journey</p>
        </div>
        <button type="button" onClick={onClose} aria-label="Close the template marketplace" className="rounded-md p-1 text-muted-foreground hover:bg-muted"><XIcon className="h-4 w-4" /></button>
      </header>

      <div className="shrink-0 px-5">
        <label className="relative block">
          <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <input
            type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search templates…" aria-label="Search templates"
            className="h-9 w-full rounded-lg border bg-white pl-8 pr-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-[#2A3FC7]/40"
          />
        </label>
        <div role="tablist" aria-label="Templates" className="mt-3 grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
          {(["emails", "designs"] as const).map((t) => (
            <button
              key={t} role="tab" type="button" aria-selected={tab === t} onClick={() => setTab(t)}
              className={cn("rounded-md px-3 py-1.5 text-sm font-medium", tab === t ? "bg-white shadow-sm" : "text-muted-foreground hover:text-foreground")}
            >
              {t === "emails" ? "Ready emails" : "Designs"}
            </button>
          ))}
        </div>
        {tab === "emails" && (
          <div className="mt-3 flex flex-wrap gap-1.5">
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
      </div>

      <div data-testid="marketplace-list" className="mt-3 min-h-0 flex-1 space-y-3.5 overflow-y-auto px-5 pb-5 pt-1">
        {tab === "emails" ? (
          emails.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">No templates match &ldquo;{query}&rdquo;.</p> :
          emails.map((e) => {
            const s = stateFromReady(e, state.design);
            return (
              <Card
                key={e.id} testId={`ready-${e.id}`} html={render(s)} label={e.name} kicker={e.category} name={e.name} desc={e.desc}
                current={state.emailId === e.id} onUse={() => chooseEmail(e)} onPreview={() => setPreviewState(s)}
              />
            );
          })
        ) : designs.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">No designs match &ldquo;{query}&rdquo;.</p>
        ) : (
          designs.map((d) => {
            const s: TemplateState = { ...state, design: d.id };
            return (
              <Card
                key={d.id} testId={`design-${d.id}`} html={render(s)} label={d.name} kicker="Design" name={d.name} desc={`${d.desc} Best for: ${d.best}.`}
                current={state.design === d.id} onUse={() => chooseDesign(d.id)} onPreview={() => setPreviewState(s)}
              />
            );
          })
        )}
      </div>

      <AlertDialog open={!!pendingEmail} onOpenChange={(o) => { if (!o) setPendingEmail(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Replace your changes?</AlertDialogTitle>
            <AlertDialogDescription>
              You edited this email. Using &ldquo;{pendingEmail?.name}&rdquo; replaces the words with the ready-made ones. The design stays.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep my changes</AlertDialogCancel>
            <AlertDialogAction onClick={() => pendingEmail && apply(pendingEmail)}>Replace</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ComposeEmailPreviewDialog
        open={!!previewState} onOpenChange={(o) => { if (!o) setPreviewState(null); }}
        subject={fillPlaceholders(previewState ? readyEmail(previewState.emailId).subject : "", values)}
        from={from} replyTo={replyTo} html={previewHtml}
      />
      </div>
    </section>
  );
}
