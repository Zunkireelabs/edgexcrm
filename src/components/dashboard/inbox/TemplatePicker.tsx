"use client";

// "Send a template" (EDGEX-272): pick one of the WhatsApp Business Account's approved templates, fill its blanks with a
// live preview, send. The server checks the pick again; the same validateParams runs here so Send only lights up when
// Meta would accept it.

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { renderText, validateParams, type Template } from "@/lib/inbox/whatsapp-templates";

export interface TemplatePick {
  name: string;
  language: string;
  header: string[];
  body: string[];
}

interface TemplatePickerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  conversationId: string;
  /** Resolves true when it was sent (the window then closes). */
  onSend: (pick: TemplatePick) => Promise<boolean>;
}

type Loaded = { templates: Template[]; unsupportedCount: number };

export function TemplatePicker({ open, onOpenChange, conversationId, onSend }: TemplatePickerProps) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Template | null>(null);
  const [header, setHeader] = useState<string[]>([]);
  const [body, setBody] = useState<string[]>([]);
  const [sending, setSending] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoaded(null);
    setError(null);
    setChosen(null);
    fetch(`/api/v1/inbox/conversations/${conversationId}/templates`)
      .then(async (res) => {
        const json = (await res.json().catch(() => null)) as { data?: Loaded; error?: { message?: string } } | null;
        if (cancelled) return;
        if (res.ok && json?.data) setLoaded(json.data);
        else setError(json?.error?.message ?? "Couldn't load the templates. Try again in a moment.");
      })
      .catch(() => !cancelled && setError("Couldn't load the templates. Try again in a moment."));
    return () => {
      cancelled = true;
    };
  }, [open, conversationId]);

  const choose = (t: Template) => {
    setChosen(t);
    setHeader(Array(t.headerParams).fill(""));
    setBody(Array(t.bodyParams).fill(""));
  };

  const params = { header, body };
  const invalid = chosen ? validateParams(chosen, params) : "Pick a template.";

  const send = async () => {
    if (!chosen || invalid || sending) return;
    setSending(true);
    try {
      if (await onSend({ name: chosen.name, language: chosen.language, header, body })) onOpenChange(false);
    } finally {
      setSending(false);
    }
  };

  const blank = (label: string, value: string, example: string | undefined, set: (v: string) => void, key: string) => (
    <div key={key} className="space-y-1">
      <Label htmlFor={key}>{label}</Label>
      <Input id={key} value={value} placeholder={example ?? ""} onChange={(e) => set(e.target.value)} />
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[560px]">
        <DialogHeader>
          <DialogTitle>Send a template</DialogTitle>
          <DialogDescription>WhatsApp only allows an approved template until the student replies.</DialogDescription>
        </DialogHeader>

        {error ? (
          <p className="text-sm text-destructive" role="alert">{error}</p>
        ) : !loaded ? (
          <p className="text-sm text-muted-foreground">Loading templates…</p>
        ) : !chosen ? (
          <div className="space-y-2">
            {loaded.templates.length === 0 ? (
              <p className="text-sm text-muted-foreground">No approved templates. Create one in WhatsApp Manager.</p>
            ) : (
              <ul className="max-h-[320px] overflow-y-auto space-y-1.5">
                {loaded.templates.map((t) => (
                  <li key={`${t.name}:${t.language}`}>
                    <button
                      type="button"
                      onClick={() => choose(t)}
                      className="w-full text-left rounded-lg border px-3 py-2 hover:bg-muted"
                    >
                      <span className="text-sm font-medium">{t.name}</span>
                      <span className="ml-2 text-xs text-muted-foreground">{t.language} · {t.category.toLowerCase()}</span>
                      <span className="block text-xs text-muted-foreground line-clamp-2">{t.bodyText}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {loaded.unsupportedCount > 0 && (
              <p className="text-xs text-muted-foreground">
                {loaded.unsupportedCount} template{loaded.unsupportedCount > 1 ? "s" : ""} can&apos;t be sent from EdgeX yet.
              </p>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <button type="button" onClick={() => setChosen(null)} className="text-xs text-muted-foreground hover:text-foreground">
              ← All templates
            </button>
            <p className="text-sm font-medium">{chosen.name}</p>
            {header.map((v, i) =>
              blank("Header blank", v, chosen.examples.header[i], (x) => setHeader((p) => p.map((o, j) => (j === i ? x : o))), `tpl-h-${i}`),
            )}
            {body.map((v, i) =>
              blank(`Blank {{${i + 1}}}`, v, chosen.examples.body[i], (x) => setBody((p) => p.map((o, j) => (j === i ? x : o))), `tpl-b-${i}`),
            )}
            <div>
              <p className="text-xs text-muted-foreground mb-1">Preview</p>
              <p className="rounded-lg bg-muted px-3 py-2 text-sm whitespace-pre-wrap break-words" data-template-preview>
                {renderText(chosen, params)}
              </p>
            </div>
            {invalid && (header.some(Boolean) || body.some(Boolean)) && (
              <p className="text-xs text-muted-foreground">{invalid}</p>
            )}
          </div>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button type="button" onClick={send} disabled={!chosen || !!invalid || sending}>
            {sending ? "Sending…" : "Send"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
