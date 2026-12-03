import { readyEmail, type DesignId, type EmailId, type ReadyEmail } from "./templates";
import type { RenderInput, TemplateBrand, TemplateContent, TemplateFacts } from "./render";

/** What the person is editing in the pop-up: which ready email, which design, and the words (edited or not). */
export interface TemplateState {
  emailId: EmailId;
  design: DesignId;
  eyebrow: string;
  heading: string;
  bodyHtml: string;
  ctaLabel: string;
  ctaUrl: string;
  signoff: string;
  /** Bumped whenever the words are replaced from OUTSIDE the editor (a ready email, blur): only then is the editable email redrawn. */
  rev: number;
  /** True once any word was edited: switching to another ready email then asks "Replace your changes?". */
  edited: boolean;
}

export function stateFromReady(e: ReadyEmail, design: DesignId, rev = 0): TemplateState {
  return { emailId: e.id, design, rev, eyebrow: e.eyebrow, heading: e.heading, bodyHtml: e.bodyHtml, ctaLabel: e.ctaLabel, ctaUrl: "", signoff: e.signoff, edited: false };
}

/** Default when the pop-up opens with the no-reply sender: design Clean, email Write your own. */
export const initialTemplateState = (): TemplateState => stateFromReady(readyEmail("blank"), "clean");

export function contentOf(s: TemplateState, preheader: string, preheaderFallback = ""): TemplateContent {
  return { eyebrow: s.eyebrow, heading: s.heading, bodyHtml: s.bodyHtml, ctaLabel: s.ctaLabel, ctaUrl: s.ctaUrl, signoff: s.signoff, preheader, preheaderFallback };
}

export function renderInputOf(
  s: TemplateState,
  ctx: { brand: TemplateBrand; facts: TemplateFacts; values: Record<string, string | null | undefined>; senderName: string | null; editable?: boolean },
): RenderInput {
  const ready = readyEmail(s.emailId);
  return {
    design: s.design, content: contentOf(s, ready.preheader, ready.preheaderFallback), brand: ctx.brand, facts: ctx.facts, step: ready.step, showFacts: ready.facts,
    icon: ready.icon, banner: ready.banner, sender: { name: ctx.senderName },
    values: ctx.values, editable: ctx.editable,
  };
}

/** {{tokens}} as blue chips while editing; chips turn back into {{tokens}} when the words are read back. */
export const chipify = (html: string, values: Record<string, string | null | undefined> = {}): string =>
  html
    // A {{placeholder}} shows the lead's real value (dashed underline, the token on hover); with no value it is an amber "x missing" chip.
    // The stored words keep the token: unchip() turns the chip back into {{name}}.
    .replace(/\{\{\s*(\w+)\s*\}\}/g, (_m, k: string) => {
      const v = values[k];
      if (v && String(v).trim()) {
        const safe = String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
        return `<span data-var="${k}" title="{{${k}}}" contenteditable="false" style="background:#EEF1FF;color:#2A3FC7;border-bottom:1px dashed #2A3FC7;border-radius:3px;padding:0 2px;font-weight:600">${safe}</span>`;
      }
      return `<span data-var="${k}" title="{{${k}}}" contenteditable="false" style="background:#FDF3E3;color:#B25E09;border:1px dashed #E0A458;border-radius:4px;padding:0 4px;font-weight:600">${k.replace(/_/g, " ")} missing</span>`;
    })
    // [[fill-in]] markers: amber chips ("Fill in: deadline"); delete the chip and type the real words.
    .replace(/\[\[\s*([^\]]{1,60}?)\s*\]\]/g, `<span data-fill="$1" contenteditable="false" style="background:#FDF3E3;color:#B25E09;border:1px dashed #E0A458;border-radius:4px;padding:0 4px;font-weight:600">Fill in: $1</span>`);
export const unchip = (html: string): string =>
  html.replace(/<span data-var="(\w+)"[^>]*>[\s\S]*?<\/span>/g, "{{$1}}").replace(/<span data-fill="([^"]+)"[^>]*>[\s\S]*?<\/span>/g, "[[$1]]");
