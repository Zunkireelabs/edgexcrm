"use client";

// WhatsApp template manager (EDGEX-273), admins only: see every template with its live status from Meta, write a new
// one and send it for approval, delete one. The form checks Meta's rules with the same function the server uses.

import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { blanksIn, renderText, validateNewTemplate, type NewTemplateInput, type Template } from "@/lib/inbox/whatsapp-templates";

interface ManagedTemplate {
  id: string | null;
  name: string;
  language: string;
  category: string;
  status: string;
  rejectedReason: string | null;
  bodyText: string;
}

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  channel: { id: string; display_name: string };
}

const STATUS: Record<string, { label: string; variant: "success" | "warning" | "destructive" | "secondary" }> = {
  APPROVED: { label: "Approved", variant: "success" },
  PENDING: { label: "Waiting", variant: "warning" },
  IN_APPEAL: { label: "Waiting", variant: "warning" },
  REJECTED: { label: "Rejected", variant: "destructive" },
  PAUSED: { label: "Paused", variant: "secondary" },
  DISABLED: { label: "Disabled", variant: "secondary" },
};
const statusOf = (s: string) => STATUS[s] ?? { label: s ? s.charAt(0) + s.slice(1).toLowerCase() : "Unknown", variant: "secondary" as const };

const EMPTY_FORM = { name: "", language: "en", category: "UTILITY", headerText: "", bodyText: "", footerText: "", exHeader: [] as string[], exBody: [] as string[] };

const errorMessage = async (res: Response, fallback: string) =>
  ((await res.json().catch(() => null)) as { error?: { message?: string } } | null)?.error?.message ?? fallback;

export function WhatsAppTemplatesDialog({ open, onOpenChange, channel }: Props) {
  const base = `/api/v1/inbox/channels/${channel.id}/templates`;
  const [templates, setTemplates] = useState<ManagedTemplate[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [view, setView] = useState<"list" | "new">("list");
  const [form, setForm] = useState(EMPTY_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [toDelete, setToDelete] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await fetch(base);
      if (!res.ok) {
        setLoadError(await errorMessage(res, "Couldn't load the templates. Try again in a moment."));
        return;
      }
      setTemplates((((await res.json()) as { data?: { templates?: ManagedTemplate[] } }).data?.templates) ?? []);
    } catch {
      setLoadError("Couldn't load the templates. Try again in a moment.");
    } finally {
      setLoading(false);
    }
  }, [base]);

  useEffect(() => {
    if (!open) return;
    setView("list");
    setForm(EMPTY_FORM);
    void load();
  }, [open, load]);

  // One example box per blank found; the arrays follow the text as it is edited.
  const headerBlanks = blanksIn(form.headerText) ?? 0;
  const bodyBlanks = blanksIn(form.bodyText) ?? 0;
  const input: NewTemplateInput = {
    name: form.name,
    language: form.language,
    category: form.category,
    headerText: form.headerText,
    bodyText: form.bodyText,
    footerText: form.footerText,
    examples: {
      header: Array.from({ length: headerBlanks }, (_, i) => form.exHeader[i] ?? ""),
      body: Array.from({ length: bodyBlanks }, (_, i) => form.exBody[i] ?? ""),
    },
  };
  const invalid = validateNewTemplate(input);
  const preview = renderText(
    { headerText: form.headerText.trim() || null, bodyText: form.bodyText.trim(), footerText: form.footerText.trim() || null } as Template,
    input.examples,
  );
  const set = (patch: Partial<typeof EMPTY_FORM>) => setForm((f) => ({ ...f, ...patch }));
  const setExample = (key: "exHeader" | "exBody", i: number, v: string) =>
    setForm((f) => {
      const next = [...f[key]];
      next[i] = v;
      return { ...f, [key]: next };
    });

  const submit = async () => {
    if (invalid || submitting) return;
    setSubmitting(true);
    try {
      const res = await fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) });
      if (!res.ok) {
        toast.error(await errorMessage(res, "Couldn't send the template to WhatsApp."));
        return;
      }
      toast.success("Sent to WhatsApp for approval. This usually takes a few minutes.");
      setForm(EMPTY_FORM);
      setView("list");
      void load();
    } finally {
      setSubmitting(false);
    }
  };

  const confirmDelete = async () => {
    if (!toDelete) return;
    const res = await fetch(`${base}?name=${encodeURIComponent(toDelete)}`, { method: "DELETE" });
    if (res.ok) toast.success(`Deleted ${toDelete}`);
    else toast.error(await errorMessage(res, "Couldn't delete the template."));
    setToDelete(null);
    void load();
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-[640px]">
          <DialogHeader>
            <DialogTitle>WhatsApp templates</DialogTitle>
            <DialogDescription>{channel.display_name}: messages WhatsApp has approved for starting or restarting a chat.</DialogDescription>
          </DialogHeader>

          {view === "list" ? (
            <div className="space-y-3">
              <div className="flex items-center gap-2">
                <Button type="button" size="sm" onClick={() => setView("new")}>New template</Button>
                <Button type="button" size="sm" variant="outline" disabled={loading} onClick={() => void load()}>
                  {loading ? "Refreshing…" : "Refresh"}
                </Button>
              </div>
              {loadError ? (
                <p className="text-sm text-destructive" role="alert">{loadError}</p>
              ) : templates === null ? (
                <p className="text-sm text-muted-foreground">Loading templates…</p>
              ) : templates.length === 0 ? (
                <p className="text-sm text-muted-foreground">No templates yet.</p>
              ) : (
                <ul className="max-h-[380px] overflow-y-auto divide-y rounded-lg border">
                  {templates.map((t) => {
                    const st = statusOf(t.status);
                    return (
                      <li key={`${t.name}:${t.language}`} className="flex items-start gap-3 px-3 py-2" data-template-row={t.name}>
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-sm font-medium">{t.name}</span>
                            <span className="text-xs text-muted-foreground">{t.language} · {t.category.toLowerCase()}</span>
                            <Badge variant={st.variant}>{st.label}</Badge>
                          </div>
                          {t.status === "REJECTED" && t.rejectedReason && (
                            <p className="text-xs text-destructive">Rejected: {t.rejectedReason}</p>
                          )}
                          <p className="text-xs text-muted-foreground line-clamp-2">{t.bodyText}</p>
                        </div>
                        <Button type="button" size="sm" variant="ghost" onClick={() => setToDelete(t.name)}>Delete</Button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          ) : (
            <div className="space-y-3 max-h-[70vh] overflow-y-auto pr-1">
              <button type="button" onClick={() => setView("list")} className="text-xs text-muted-foreground hover:text-foreground">
                ← All templates
              </button>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="tpl-name">Name</Label>
                  <Input id="tpl-name" value={form.name} placeholder="application_update" onChange={(e) => set({ name: e.target.value.toLowerCase().replace(/\s/g, "_") })} />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="tpl-language">Language</Label>
                  <Input id="tpl-language" value={form.language} placeholder="en" onChange={(e) => set({ language: e.target.value.trim() })} />
                </div>
              </div>
              <div className="space-y-1">
                <Label>Category</Label>
                <Select value={form.category} onValueChange={(v) => set({ category: v })}>
                  <SelectTrigger aria-label="Category"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="UTILITY">Utility</SelectItem>
                    <SelectItem value="MARKETING">Marketing</SelectItem>
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">Utility = updates about something the student asked for; Marketing = offers and promotions.</p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="tpl-header">Header (optional)</Label>
                <Input id="tpl-header" value={form.headerText} maxLength={60} onChange={(e) => set({ headerText: e.target.value })} />
              </div>
              <div className="space-y-1">
                <Label htmlFor="tpl-body">Body</Label>
                <Textarea id="tpl-body" rows={4} value={form.bodyText} placeholder="Hi {{1}}, your application has an update. Reply to continue." onChange={(e) => set({ bodyText: e.target.value })} />
                <p className="text-xs text-muted-foreground">Write a blank as {"{{1}}"}, {"{{2}}"}, … It can&apos;t start or end the message.</p>
              </div>
              <div className="space-y-1">
                <Label htmlFor="tpl-footer">Footer (optional)</Label>
                <Input id="tpl-footer" value={form.footerText} maxLength={60} onChange={(e) => set({ footerText: e.target.value })} />
              </div>
              {(headerBlanks > 0 || bodyBlanks > 0) && (
                <div className="space-y-2 rounded-lg border p-3">
                  <p className="text-xs text-muted-foreground">WhatsApp needs an example for each blank to review the template.</p>
                  {input.examples.header.map((v, i) => (
                    <div key={`h${i}`} className="space-y-1">
                      <Label htmlFor={`tpl-exh-${i}`}>Example for header {"{{1}}"}</Label>
                      <Input id={`tpl-exh-${i}`} value={v} onChange={(e) => setExample("exHeader", i, e.target.value)} />
                    </div>
                  ))}
                  {input.examples.body.map((v, i) => (
                    <div key={`b${i}`} className="space-y-1">
                      <Label htmlFor={`tpl-exb-${i}`}>Example for {`{{${i + 1}}}`}</Label>
                      <Input id={`tpl-exb-${i}`} value={v} onChange={(e) => setExample("exBody", i, e.target.value)} />
                    </div>
                  ))}
                </div>
              )}
              <div>
                <p className="text-xs text-muted-foreground mb-1">Preview</p>
                <p className="rounded-lg bg-muted px-3 py-2 text-sm whitespace-pre-wrap break-words min-h-9" data-template-preview>{preview}</p>
              </div>
              {invalid && form.bodyText.trim() && <p className="text-xs text-muted-foreground" data-template-invalid>{invalid}</p>}
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setView("list")}>Cancel</Button>
                <Button type="button" disabled={!!invalid || submitting} onClick={() => void submit()}>
                  {submitting ? "Sending…" : "Submit for approval"}
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={toDelete !== null}
        onOpenChange={(o) => !o && setToDelete(null)}
        title={`Delete ${toDelete ?? ""}?`}
        description="You can't reuse this name for 30 days."
        confirmLabel="Delete"
        tone="danger"
        onConfirm={confirmDelete}
      />
    </>
  );
}
