"use client";

import { useState, useEffect } from "react";
import { FOOTER_LINK_KEYS, cleanFooterUrl, type FooterLinkKey } from "@/lib/email/template/footer-links";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { EnvelopeSimpleIcon } from "@/components/icons";
import { toast } from "sonner";

interface EmailSenderSettings {
  from_name: string | null;
  from_address: string | null;
  reply_to: string | null;
  domain_verified: boolean;
  no_reply_address: string | null;
  template_color: string | null;
  template_accent: string | null;
  template_logo_url: string | null;
  footer_links?: Partial<Record<FooterLinkKey, string>> | null;
  updated_at: string | null;
}

const HEX = /^#[0-9a-fA-F]{6}$/;

/** A small swatch next to a colour box: the colour when it is valid, an empty outline otherwise. */
function Swatch({ value }: { value: string }) {
  const ok = HEX.test(value.trim());
  return (
    <span
      aria-hidden
      className="inline-block h-9 w-9 shrink-0 rounded-md border"
      style={ok ? { backgroundColor: value.trim() } : undefined}
    />
  );
}

/** The footer link fields, in the order they are shown. */
const FOOTER_FIELDS: { key: FooterLinkKey; label: string }[] = [
  { key: "website", label: "Website" },
  { key: "facebook", label: "Facebook" },
  { key: "instagram", label: "Instagram" },
  { key: "linkedin", label: "LinkedIn" },
  { key: "youtube", label: "YouTube" },
  { key: "tiktok", label: "TikTok" },
  { key: "x", label: "X" },
  { key: "privacy", label: "Privacy policy" },
  { key: "terms", label: "Terms of service" },
];
const EMPTY_LINKS = Object.fromEntries(FOOTER_LINK_KEYS.map((k) => [k, ""])) as Record<FooterLinkKey, string>;
const BAD_LINK = "Use a link starting with https://";

export function EmailSenderCard() {
  const [settings, setSettings] = useState<EmailSenderSettings>({
    from_name: null,
    from_address: null,
    reply_to: null,
    domain_verified: false,
    no_reply_address: null,
    template_color: null,
    template_accent: null,
    template_logo_url: null,
    updated_at: null,
  });
  const [form, setForm] = useState({
    from_name: "",
    from_address: "",
    reply_to: "",
    no_reply_address: "",
    template_color: "",
    template_accent: "",
    template_logo_url: "",
  });
  const [links, setLinks] = useState<Record<FooterLinkKey, string>>(EMPTY_LINKS);
  const [linkErrors, setLinkErrors] = useState<Partial<Record<FooterLinkKey, string>>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch("/api/v1/settings/email-sender")
      .then((r) => r.json())
      .then((json) => {
        const d: EmailSenderSettings = json.data;
        setSettings(d);
        setForm({
          from_name: d.from_name ?? "",
          from_address: d.from_address ?? "",
          reply_to: d.reply_to ?? "",
          no_reply_address: d.no_reply_address ?? "",
          template_color: d.template_color ?? "",
          template_accent: d.template_accent ?? "",
          template_logo_url: d.template_logo_url ?? "",
        });
        setLinks({ ...EMPTY_LINKS, ...(d.footer_links ?? {}) });
      })
      .catch(() => toast.error("Couldn't load email sender settings. Try again."))
      .finally(() => setLoading(false));
  }, []);

  async function handleSave() {
    // A bad link is shown under its own field and nothing is sent.
    const bad: Partial<Record<FooterLinkKey, string>> = {};
    for (const k of FOOTER_LINK_KEYS) if (links[k].trim() && !cleanFooterUrl(links[k])) bad[k] = BAD_LINK;
    setLinkErrors(bad);
    if (Object.keys(bad).length) return;
    setSaving(true);
    try {
      const res = await fetch("/api/v1/settings/email-sender", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          from_name: form.from_name || null,
          from_address: form.from_address || null,
          reply_to: form.reply_to || null,
          no_reply_address: form.no_reply_address || null,
          template_color: form.template_color || null,
          template_accent: form.template_accent || null,
          template_logo_url: form.template_logo_url || null,
          footer_links: Object.fromEntries(FOOTER_LINK_KEYS.map((k) => [k, links[k].trim()])),
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        const details = (json.error?.details ?? {}) as Record<string, string[]>;
        const fromServer: Partial<Record<FooterLinkKey, string>> = {};
        for (const k of FOOTER_LINK_KEYS) if (details[`footer_links.${k}`]?.[0]) fromServer[k] = details[`footer_links.${k}`][0];
        if (Object.keys(fromServer).length) setLinkErrors(fromServer);
        const firstError = Object.values(json.error?.details ?? json.errors ?? {}).flat()[0] as string | undefined;
        toast.error(firstError ?? "Couldn't save settings. Try again.");
        return;
      }
      setSettings(json.data);
      setLinks({ ...EMPTY_LINKS, ...(json.data?.footer_links ?? {}) });
      toast.success("Email sender settings saved");
    } catch {
      toast.error("Couldn't save settings. Try again.");
    } finally {
      setSaving(false);
    }
  }

  if (loading) return null;

  return (
    <div className="border rounded-lg p-6 space-y-4">
      <div className="flex items-center gap-2">
        <EnvelopeSimpleIcon className="h-4 w-4 text-muted-foreground" />
        <h2 className="font-semibold">Email Sender Identity</h2>
        {settings.domain_verified ? (
          <Badge variant="default" className="ml-auto bg-green-100 text-green-700 border-green-200">
            Verified — sending from your domain
          </Badge>
        ) : (
          <Badge variant="secondary" className="ml-auto">
            Pending verification — sending as your name from EdgeX, replies go to you
          </Badge>
        )}
      </div>

      <div className="grid gap-4">
        <div className="space-y-1.5">
          <Label htmlFor="email-sender-name">Display name</Label>
          <Input
            id="email-sender-name"
            placeholder="e.g. Admizz Education"
            value={form.from_name}
            onChange={(e) => setForm((f) => ({ ...f, from_name: e.target.value }))}
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="email-sender-address">From address</Label>
          <Input
            id="email-sender-address"
            type="email"
            placeholder="e.g. hello@yourdomain.com"
            value={form.from_address}
            onChange={(e) => setForm((f) => ({ ...f, from_address: e.target.value }))}
          />
          <p className="text-xs text-muted-foreground">
            To send from your own domain we need to verify it — your admin will receive DNS records to add.
          </p>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="email-sender-replyto">Reply-To</Label>
          <Input
            id="email-sender-replyto"
            type="email"
            placeholder="e.g. hello@yourdomain.com"
            value={form.reply_to}
            onChange={(e) => setForm((f) => ({ ...f, reply_to: e.target.value }))}
          />
        </div>

        <div className="space-y-1.5 border-t pt-4">
          <Label htmlFor="email-sender-noreply">No-reply address (optional)</Label>
          <Input
            id="email-sender-noreply"
            type="email"
            placeholder="e.g. no-reply@yourdomain.com"
            value={form.no_reply_address}
            onChange={(e) => setForm((f) => ({ ...f, no_reply_address: e.target.value }))}
          />
          <p className="text-xs text-muted-foreground">
            A second sender for information emails. It must be on the same domain as the From address. Emails sent from it
            use the company layout (logo, colour bar and footer), and the pop-up has a Preview button.
          </p>
          {form.no_reply_address.trim() && !settings.domain_verified && (
            <p role="status" className="text-xs font-medium text-amber-600">
              Not active yet: it appears in the New email pop-up once the company address is verified.
            </p>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="email-template-color">Layout colour</Label>
            <div className="flex items-center gap-2">
              <Input
                id="email-template-color"
                placeholder="#0D1282"
                value={form.template_color}
                onChange={(e) => setForm((f) => ({ ...f, template_color: e.target.value }))}
              />
              <Swatch value={form.template_color} />
            </div>
            <p className="text-xs text-muted-foreground">Colour bar and footer. Empty uses the company brand colour.</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="email-template-accent">Accent colour</Label>
            <div className="flex items-center gap-2">
              <Input
                id="email-template-accent"
                placeholder="#FDED22"
                value={form.template_accent}
                onChange={(e) => setForm((f) => ({ ...f, template_accent: e.target.value }))}
              />
              <Swatch value={form.template_accent} />
            </div>
            <p className="text-xs text-muted-foreground">A short tab in the colour bar and the footer link. Optional.</p>
          </div>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="email-template-logo">Logo link (https)</Label>
          <div className="flex items-center gap-2">
            <Input
              id="email-template-logo"
              type="url"
              placeholder="https://edgex.zunkireelabs.com/email/admizz-logo.png"
              value={form.template_logo_url}
              onChange={(e) => setForm((f) => ({ ...f, template_logo_url: e.target.value }))}
            />
            {/^https:\/\//i.test(form.template_logo_url.trim()) && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={form.template_logo_url.trim()} alt="Logo preview" className="h-9 w-9 shrink-0 rounded-md border object-contain" />
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            Shown at the top of the layout. Use a PNG or JPG: Outlook does not show .webp. Empty uses the company logo, then the
            company name.
          </p>
        </div>
      </div>

      <div className="space-y-3 border-t pt-4">
        <div>
          <h3 className="text-sm font-medium">Footer links</h3>
          <p className="text-xs text-muted-foreground">
            Shown at the bottom of designed emails: social icons, then the website, then Privacy and Terms. Leave a box empty to hide it.
          </p>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          {FOOTER_FIELDS.map(({ key, label }) => (
            <div key={key} className="space-y-1.5">
              <Label htmlFor={`email-footer-${key}`}>{label}</Label>
              <Input
                id={`email-footer-${key}`}
                type="url"
                placeholder="https://…"
                value={links[key]}
                aria-invalid={linkErrors[key] ? true : undefined}
                onChange={(e) => {
                  setLinks((l) => ({ ...l, [key]: e.target.value }));
                  setLinkErrors((er) => ({ ...er, [key]: undefined }));
                }}
              />
              {linkErrors[key] && <p role="alert" className="text-xs text-destructive">{linkErrors[key]}</p>}
            </div>
          ))}
        </div>
      </div>

      <Button onClick={handleSave} disabled={saving} size="sm">
        {saving ? "Saving…" : "Save"}
      </Button>
    </div>
  );
}
