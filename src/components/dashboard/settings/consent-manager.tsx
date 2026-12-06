"use client";

import { useConfirm } from "@/components/ui/confirm-dialog";
import { useState, useEffect, useCallback, useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { FileTextIcon, ToggleLeftIcon, ToggleRightIcon } from "@/components/icons";
import { toast } from "sonner";
import { DEFAULT_CONSENT_TEMPLATE } from "@/lib/consent/default-template";
import { CONSENT_MERGE_FIELDS, findUnknownPlaceholders } from "@/lib/consent/merge";
import { consentRequirementGroups } from "@/lib/consent/readiness";
import { StatusDot } from "@/components/ui/status-dot";

interface ConsentTemplate {
  id: string;
  title: string;
  body: string;
  version: number;
  require_drawn_signature: boolean;
  link_expiry_days: number;
  is_active: boolean;
}

function buildDefault(): Omit<ConsentTemplate, "id" | "version"> {
  return {
    title: "Student Consent & Authorization",
    body: "",
    require_drawn_signature: false,
    link_expiry_days: 14,
    is_active: false,
  };
}

export function ConsentManager() {
  const { confirm, confirmDialog } = useConfirm();
  const [template, setTemplate] = useState<ConsentTemplate | null>(null);
  const [form, setForm] = useState(buildDefault());
  const unknownPlaceholders = useMemo(() => findUnknownPlaceholders(form.body), [form.body]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  const fetchTemplate = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/v1/consent-template");
      if (res.ok) {
        const json = await res.json();
        const data = json.data as ConsentTemplate | null;
        setTemplate(data);
        if (data) {
          setForm({
            title: data.title,
            body: data.body,
            require_drawn_signature: data.require_drawn_signature,
            link_expiry_days: data.link_expiry_days,
            is_active: data.is_active,
          });
        }
      }
    } catch {
      toast.error("Couldn't load consent template. Try again.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { fetchTemplate(); }, [fetchTemplate]);

  async function handleSave() {
    if (!form.title.trim()) { toast.error("Title is required"); return; }
    if (!form.body.trim()) { toast.error("Consent document body is required"); return; }

    setSaving(true);
    try {
      const res = await fetch("/api/v1/consent-template", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(form),
      });
      if (!res.ok) {
        const err = await res.json();
        throw new Error(err.error?.message || "Couldn't save. Try again.");
      }
      const json = await res.json();
      const saved = json.data as ConsentTemplate;
      setTemplate(saved);
      toast.success(`Consent template saved (v${saved.version})`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't save template. Try again.");
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleActive() {
    const newActive = !form.is_active;
    if (newActive && (!form.body.trim() || !form.title.trim())) {
      toast.error("Add a title and body before activating the consent gate");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/v1/consent-template", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...form, is_active: newActive }),
      });
      if (!res.ok) throw new Error("Couldn't update. Try again.");
      setForm((f) => ({ ...f, is_active: newActive }));
      toast.success(newActive ? "Consent gate activated" : "Consent gate deactivated");
    } catch {
      toast.error("Couldn't update consent gate. Try again.");
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <Card id="consent">
        <CardHeader>
          <CardTitle className="text-lg flex items-center gap-2">
            <FileTextIcon className="h-5 w-5" />
            Student Consent
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-sm text-muted-foreground">Loading…</p>
        </CardContent>
      </Card>
    );
  }

  return (
    <Card id="consent">
      <CardHeader className="flex flex-row items-start justify-between">
        <div>
          <CardTitle className="text-lg flex items-center gap-2">
            <FileTextIcon className="h-5 w-5" />
            Student Consent
          </CardTitle>
          <CardDescription>
            Require students to sign a consent document before any application can be created.
            {template && <span className="ml-1 text-xs text-muted-foreground/70">(v{template.version})</span>}
          </CardDescription>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <StatusDot tone={form.is_active ? "success" : "neutral"}>
            {form.is_active ? "Gate on" : "Gate off"}
          </StatusDot>
          <button
            type="button"
            onClick={handleToggleActive}
            disabled={saving}
            title={form.is_active ? "Deactivate consent gate" : "Activate consent gate"}
            className="text-muted-foreground hover:text-foreground transition-colors"
          >
            {form.is_active
              ? <ToggleRightIcon className="h-6 w-6 text-green-600" />
              : <ToggleLeftIcon className="h-6 w-6" />
            }
          </button>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        <div className="space-y-1.5">
          <Label>Title</Label>
          <Input
            value={form.title}
            onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
            placeholder="e.g. Student Consent & Authorization"
          />
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <Label>Consent Document Body</Label>
            <button
              type="button"
              className="text-xs font-medium text-primary hover:underline"
              onClick={async () => {
                if (
                  form.body.trim() &&
                  !(await confirm({
                    title: "Replace the consent text?",
                    description: "Replace the current consent text with the default template?",
                    confirmLabel: "Replace",
                    tone: "default",
                  }))
                ) {
                  return;
                }
                setForm((f) => ({ ...f, body: DEFAULT_CONSENT_TEMPLATE }));
                toast.success("Default template inserted — review and Save");
              }}
            >
              Insert default template
            </button>
          </div>
          <textarea
            value={form.body}
            onChange={(e) => setForm((f) => ({ ...f, body: e.target.value }))}
            placeholder="Enter the full text of the consent document that students will read and sign…"
            rows={8}
            className="w-full px-3 py-2 text-sm border border-input rounded-md bg-background focus:outline-none focus:ring-2 focus:ring-ring resize-none"
          />
          {unknownPlaceholders.length > 0 && (
            <p role="alert" className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-md px-3 py-2">
              These placeholders aren&apos;t recognised and will show as-is to students:{" "}
              {unknownPlaceholders.map((t) => `{{${t}}}`).join(", ")}. Check the spelling against the list below.
            </p>
          )}
          {form.body.trim() && (
            <div className="rounded-md border border-blue-200 bg-blue-50 px-3 py-2 text-xs text-blue-900 space-y-1">
              <p className="font-medium">Before a consent can be sent, each student needs:</p>
              <ul className="list-disc pl-4">
                {consentRequirementGroups(form.body).map((g) => (
                  <li key={g.section}>
                    <span className="font-medium">{g.section}:</span> {g.fields.join(", ")}
                  </li>
                ))}
              </ul>
              <p className="text-blue-800">
                Staff fill these in Student Details (Edit); the assignee is the person assigned to the lead. Consent can&apos;t be
                sent while any is missing. For a student with no guardian, choose &quot;None / Not applicable&quot;.
              </p>
            </div>
          )}
          <p className="text-xs text-muted-foreground">
            Merge fields auto-fill per student when the link is sent:{" "}
            {CONSENT_MERGE_FIELDS.map((field, i) => (
              <span key={field}>
                <code className="text-foreground">{`{{${field}}}`}</code>
                {i < CONSENT_MERGE_FIELDS.length - 1 ? ", " : ""}
              </span>
            ))}
          </p>
        </div>

        <div className="grid grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <Label>Link Expiry (days)</Label>
            <Input
              type="number"
              min={1}
              max={90}
              value={form.link_expiry_days}
              onChange={(e) => setForm((f) => ({ ...f, link_expiry_days: Math.max(1, Number(e.target.value)) }))}
            />
          </div>
          <div className="space-y-1.5">
            <Label className="block mb-2">Require Drawn Signature</Label>
            <button
              type="button"
              onClick={() => setForm((f) => ({ ...f, require_drawn_signature: !f.require_drawn_signature }))}
              className="text-muted-foreground hover:text-foreground transition-colors"
              title={form.require_drawn_signature ? "Disable drawn signature" : "Enable drawn signature"}
            >
              {form.require_drawn_signature
                ? <ToggleRightIcon className="h-6 w-6 text-green-600" />
                : <ToggleLeftIcon className="h-6 w-6" />
              }
            </button>
          </div>
        </div>

        <div className="flex justify-end pt-2">
          <Button onClick={handleSave} disabled={saving}>
            {saving ? "Saving…" : "Save Template"}
          </Button>
        </div>
      </CardContent>
      {confirmDialog}
    </Card>
  );
}
