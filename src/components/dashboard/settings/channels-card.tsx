"use client";

import { useState, useEffect, useCallback } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { WhatsappAiForm } from "./whatsapp-ai-form";
import type { WhatsappAiConfig } from "@/lib/inbox/whatsapp-ai-config";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  ChatTextIcon,
  PlusIcon,
  TrashIcon,
  CopyIcon,
  CheckIcon,
  KeyIcon,
} from "@/components/icons";
import { toast } from "sonner";
import { useRouter } from "next/navigation";
import { formatDate, formatDateTime } from "@/lib/date";
import { WhatsAppTemplatesDialog } from "./whatsapp-templates-dialog";

interface ChannelHealth {
  ok: boolean;
  checked_at: string;
  display_phone_number: string | null;
  verified_name: string | null;
  name_status: string | null;
  quality_rating: string | null;
  connected: boolean;
  subscribed_apps: string[] | null;
  last_error: string | null;
}

interface InboxChannel {
  id: string;
  provider: string;
  external_account_id: string;
  display_name: string;
  status: string;
  access_token_set: boolean;
  webhook_url: string;
  waba_id: string | null;
  accept_required?: boolean;
  /** Only in the response for owners and admins. */
  whatsapp_ai?: WhatsappAiConfig;
  health: ChannelHealth | null;
  created_at: string;
  updated_at: string;
}

interface ConnectResult {
  channel: { id: string; display_name: string; provider: string };
  webhook_url: string;
}

/** The API's own words: a validation error's first field message, else error.message. */
function apiErrorText(json: unknown, fallback: string): string {
  const err = (json as { error?: { message?: string; details?: Record<string, string[]> } } | null)?.error;
  const firstDetail = err?.details ? Object.values(err.details).flat()[0] : undefined;
  return firstDetail ?? err?.message ?? fallback;
}

function HealthRows({ ch }: { ch: InboxChannel }) {
  const h = ch.health;
  if (!h) return <p className="text-xs text-muted-foreground">Not checked yet.</p>;
  const rows: [string, string][] = [
    ["Number", h.display_phone_number ?? "—"],
    ["Verified name", h.verified_name ?? "—"],
    ["Display name status", h.name_status ?? "—"],
    ["Quality", h.quality_rating ?? "—"],
    ["Connected", h.ok ? (h.connected ? "✓" : "✗") : "—"],
    [
      "Apps subscribed",
      !ch.waba_id
        ? "add the WhatsApp Business Account ID to check"
        : h.subscribed_apps === null
          ? "—"
          : h.subscribed_apps.length === 0
            ? "none"
            : h.subscribed_apps.join(", "),
    ],
  ];
  return (
    <div className="space-y-1">
      <dl className="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5 text-xs">
        {rows.map(([k, v]) => (
          <div key={k} className="contents">
            <dt className="text-muted-foreground">{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
      </dl>
      <p className="text-xs text-muted-foreground">Last checked {formatDateTime(h.checked_at)}</p>
      {h.last_error && <p className="text-xs text-destructive">{h.last_error}</p>}
    </div>
  );
}

function CopyBox({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  }

  return (
    <div className="space-y-1">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <div className="flex items-center gap-2">
        <code className="flex-1 rounded bg-muted px-2 py-1.5 text-xs font-mono break-all">
          {value}
        </code>
        <Button size="sm" variant="ghost" className="h-7 w-7 shrink-0 p-0" onClick={copy}>
          {copied ? <CheckIcon className="h-3.5 w-3.5 text-green-600" /> : <CopyIcon className="h-3.5 w-3.5" />}
        </Button>
      </div>
    </div>
  );
}

/** isAdmin: passed down from the settings modal (like EmailBlastSettingsCard), so non-admins never see Templates. */
export function ChannelsCard({ isAdmin = false }: { isAdmin?: boolean } = {}) {
  const router = useRouter();
  const [channels, setChannels] = useState<InboxChannel[]>([]);
  const [loading, setLoading] = useState(true);
  const [connectOpen, setConnectOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<InboxChannel | null>(null);
  const [templatesFor, setTemplatesFor] = useState<InboxChannel | null>(null);
  const [successResult, setSuccessResult] = useState<ConnectResult | null>(null);

  const [form, setForm] = useState({ phone_number_id: "", access_token: "", display_name: "", waba_id: "" });
  const [saving, setSaving] = useState(false);

  const [tokenTarget, setTokenTarget] = useState<InboxChannel | null>(null);
  const [newToken, setNewToken] = useState("");
  const [newWabaId, setNewWabaId] = useState("");
  const [updatingToken, setUpdatingToken] = useState(false);

  const [checkingId, setCheckingId] = useState<string | null>(null);
  const [registerTarget, setRegisterTarget] = useState<InboxChannel | null>(null);
  const [pin, setPin] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch("/api/v1/inbox/channels");
      if (res.ok) {
        const json = await res.json() as { data: InboxChannel[] };
        setChannels(json.data ?? []);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function handleConnect() {
    if (!form.phone_number_id || !form.access_token || !form.display_name) {
      toast.error("All fields are required");
      return;
    }
    setSaving(true);
    try {
      const res = await fetch("/api/v1/inbox/channels", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: "whatsapp",
          external_account_id: form.phone_number_id,
          access_token: form.access_token,
          display_name: form.display_name,
          ...(form.waba_id.trim() && { waba_id: form.waba_id.trim() }),
        }),
      });
      const json = await res.json().catch(() => null) as { data?: ConnectResult } | null;
      if (!res.ok) {
        toast.error(apiErrorText(json, "Couldn't connect WhatsApp. Try again."));
        return;
      }
      setConnectOpen(false);
      setForm({ phone_number_id: "", access_token: "", display_name: "", waba_id: "" });
      setSuccessResult(json?.data ?? null);
      await load();
      router.refresh();
    } finally {
      setSaving(false);
    }
  }

  async function handleUpdateToken() {
    const wabaChanged = !!tokenTarget && newWabaId.trim() !== (tokenTarget.waba_id ?? "");
    if (!tokenTarget || (!newToken.trim() && !wabaChanged)) {
      toast.error("Enter a new access token or Business Account ID");
      return;
    }
    setUpdatingToken(true);
    try {
      const res = await fetch(`/api/v1/inbox/channels/${tokenTarget.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(newToken.trim() && { access_token: newToken.trim() }),
          ...(wabaChanged && { waba_id: newWabaId.trim() }),
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(apiErrorText(json, "Couldn't update. Try again."));
        return;
      }
      toast.success(`${tokenTarget.display_name} updated`);
      setTokenTarget(null);
      setNewToken("");
      await load();
      router.refresh();
    } finally {
      setUpdatingToken(false);
    }
  }

  // Read-only check, or (with a PIN) register the number first. Either way the card then shows the latest health.
  async function setAcceptRequired(ch: InboxChannel, on: boolean) {
    const show = (value: boolean) => setChannels((list) => list.map((c) => (c.id === ch.id ? { ...c, accept_required: value } : c)));
    show(on);
    try {
      const res = await fetch(`/api/v1/inbox/channels/${ch.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accept_required: on }),
      });
      if (!res.ok) throw new Error(apiErrorText(await res.json().catch(() => null), "Couldn't save this setting"));
    } catch (err) {
      show(!on);
      toast.error(err instanceof Error ? err.message : "Couldn't save this setting");
    }
  }

  async function verify(ch: InboxChannel, registerPin?: string): Promise<boolean> {
    setCheckingId(ch.id);
    try {
      const res = await fetch(`/api/v1/inbox/channels/${ch.id}/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(registerPin ? { register: { pin: registerPin } } : {}),
      });
      const json = await res.json().catch(() => null) as { data?: ChannelHealth } | null;
      if (!res.ok || !json?.data) {
        toast.error(apiErrorText(json, "Couldn't check the connection. Try again."));
        return false;
      }
      const health = json.data;
      setChannels((list) => list.map((c) => (c.id === ch.id ? { ...c, health } : c)));
      if (health.last_error) toast.error(health.last_error);
      else toast.success(health.connected ? "WhatsApp is connected" : "Checked. The number isn't connected yet");
      return !health.last_error;
    } finally {
      setCheckingId(null);
    }
  }

  async function handleRegister() {
    if (!registerTarget) return;
    if (!/^\d{6}$/.test(pin)) {
      toast.error("Enter the 6-digit PIN");
      return;
    }
    const ok = await verify(registerTarget, pin);
    setPin("");
    if (ok) setRegisterTarget(null);
  }

  async function handleDelete() {
    if (!deleteTarget) return;
    const res = await fetch(`/api/v1/inbox/channels/${deleteTarget.id}`, { method: "DELETE" });
    if (res.ok) {
      toast.success(`${deleteTarget.display_name} disconnected`);
      setDeleteTarget(null);
      await load();
      router.refresh();
    } else {
      toast.error("Couldn't disconnect channel. Try again.");
    }
  }

  return (
    <>
      {templatesFor && (
        <WhatsAppTemplatesDialog open onOpenChange={(o) => !o && setTemplatesFor(null)} channel={templatesFor} />
      )}
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="flex items-center gap-2">
                <ChatTextIcon className="h-5 w-5" />
                Messaging Channels
              </CardTitle>
              <CardDescription>
                Connect WhatsApp (and future channels) to receive and send messages in the Inbox.
              </CardDescription>
            </div>
            <Button size="sm" onClick={() => setConnectOpen(true)}>
              <PlusIcon className="h-4 w-4 mr-1" />
              Connect WhatsApp
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          {loading ? (
            <p className="text-sm text-muted-foreground">Loading channels…</p>
          ) : channels.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No channels connected yet. Click <strong>Connect WhatsApp</strong> to get started.
            </p>
          ) : (
            <div className="space-y-3">
              {channels.map((ch) => (
                <div
                  key={ch.id}
                  className="flex items-start justify-between gap-3 rounded-md border p-3"
                >
                  <div className="space-y-2 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium">{ch.display_name}</span>
                      <Badge
                        variant="secondary"
                        className={
                          ch.status === "active"
                            ? "bg-green-50 text-green-700"
                            : "bg-gray-100 text-gray-500"
                        }
                      >
                        {ch.status}
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {ch.provider} · ID: {ch.external_account_id} · Token:{" "}
                      {ch.access_token_set
                        ? `set · updated ${formatDate(ch.updated_at)}`
                        : "not set"}
                    </p>
                    {ch.provider === "whatsapp" && <HealthRows ch={ch} />}
                    {ch.provider === "whatsapp" && isAdmin && (
                      <label className="flex items-center gap-2 text-xs">
                        <Switch checked={ch.accept_required === true} onCheckedChange={(on) => void setAcceptRequired(ch, on)} data-accept-required />
                        Counselors must accept a chat before replying
                      </label>
                    )}
                    {ch.provider === "whatsapp" && isAdmin && ch.whatsapp_ai && (
                      <WhatsappAiForm key={`${ch.id}-${JSON.stringify(ch.whatsapp_ai)}`} channelId={ch.id} initial={ch.whatsapp_ai} onSaved={() => void load()} apiErrorText={apiErrorText} />
                    )}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {ch.provider === "whatsapp" && (
                      <>
                        {ch.health?.ok && !ch.health.connected && (
                          <Button size="sm" variant="outline" onClick={() => { setRegisterTarget(ch); setPin(""); }}>
                            Register number
                          </Button>
                        )}
                        <Button size="sm" variant="outline" disabled={checkingId === ch.id} onClick={() => void verify(ch)}>
                          {checkingId === ch.id ? "Checking…" : "Check connection"}
                        </Button>
                        {isAdmin && (
                          <Button size="sm" variant="outline" onClick={() => setTemplatesFor(ch)}>Templates</Button>
                        )}
                      </>
                    )}
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-8 w-8 p-0"
                      title="Update token"
                      onClick={() => { setTokenTarget(ch); setNewToken(""); setNewWabaId(ch.waba_id ?? ""); }}
                    >
                      <KeyIcon className="h-4 w-4" />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-8 w-8 p-0 text-destructive hover:text-destructive"
                      onClick={() => setDeleteTarget(ch)}
                    >
                      <TrashIcon className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Connect WhatsApp dialog */}
      <Dialog open={connectOpen} onOpenChange={setConnectOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Connect WhatsApp</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="phone_number_id">Phone Number ID</Label>
              <Input
                id="phone_number_id"
                placeholder="1234567890123"
                value={form.phone_number_id}
                onChange={(e) => setForm((f) => ({ ...f, phone_number_id: e.target.value }))}
              />
              <p className="text-xs text-muted-foreground">
                Found in Meta Developer Portal → WhatsApp → API Setup
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="access_token">Access Token</Label>
              <Input
                id="access_token"
                type="password"
                placeholder="EAAxxxxxxxxxxxxxx"
                value={form.access_token}
                onChange={(e) => setForm((f) => ({ ...f, access_token: e.target.value }))}
              />
              <p className="text-xs text-muted-foreground">
                Temporary (24h) or permanent System User token from Meta
              </p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="display_name">Display Name</Label>
              <Input
                id="display_name"
                placeholder="e.g. Main WhatsApp"
                value={form.display_name}
                onChange={(e) => setForm((f) => ({ ...f, display_name: e.target.value }))}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="waba_id">WhatsApp Business Account ID (optional)</Label>
              <Input
                id="waba_id"
                inputMode="numeric"
                placeholder="1234567890123"
                value={form.waba_id}
                onChange={(e) => setForm((f) => ({ ...f, waba_id: e.target.value }))}
              />
              <p className="text-xs text-muted-foreground">
                Lets EdgeX check which apps receive this number&apos;s messages.
              </p>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConnectOpen(false)}>
              Cancel
            </Button>
            <Button onClick={handleConnect} disabled={saving}>
              {saving ? "Connecting…" : "Connect"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Post-connect webhook info dialog */}
      <Dialog open={!!successResult} onOpenChange={(open) => { if (!open) setSuccessResult(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>WhatsApp connected ✓</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <p className="text-sm text-muted-foreground">
              The webhook for this app is already configured — no action needed in Meta.
              The callback URL below is shown for reference only.
            </p>
            {successResult && (
              <CopyBox label="Callback URL (reference only)" value={successResult.webhook_url} />
            )}
          </div>
          <DialogFooter>
            <Button onClick={() => setSuccessResult(null)}>Done</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Update token */}
      <Dialog open={!!tokenTarget} onOpenChange={(open) => { if (!open) { setTokenTarget(null); setNewToken(""); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Update {tokenTarget?.display_name}</DialogTitle>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="new_access_token">New Access Token</Label>
            <Input
              id="new_access_token"
              type="password"
              placeholder="EAAxxxxxxxxxxxxxx"
              value={newToken}
              onChange={(e) => setNewToken(e.target.value)}
            />
            <p className="text-xs text-muted-foreground">
              Leave empty to keep the current token. This keeps the channel&apos;s conversation history, unlike
              disconnecting and reconnecting.
            </p>
          </div>
          {tokenTarget?.provider === "whatsapp" && (
            <div className="space-y-1.5">
              <Label htmlFor="edit_waba_id">WhatsApp Business Account ID (optional)</Label>
              <Input
                id="edit_waba_id"
                inputMode="numeric"
                value={newWabaId}
                onChange={(e) => setNewWabaId(e.target.value)}
              />
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => { setTokenTarget(null); setNewToken(""); }}>
              Cancel
            </Button>
            <Button onClick={handleUpdateToken} disabled={updatingToken}>
              {updatingToken ? "Updating…" : "Save"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Register number (only offered when Meta says it isn't connected) */}
      <Dialog open={!!registerTarget} onOpenChange={(open) => { if (!open) { setRegisterTarget(null); setPin(""); } }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Register {registerTarget?.display_name}</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <p className="text-sm text-muted-foreground">
              Meta allows 10 registration attempts per 72 hours. If two-step verification is already on, enter that
              PIN; otherwise this PIN becomes the new one. Keep it safe; EdgeX doesn&apos;t store it.
            </p>
            <div className="space-y-1.5">
              <Label htmlFor="register_pin">6-digit PIN</Label>
              <Input
                id="register_pin"
                type="password"
                inputMode="numeric"
                autoComplete="off"
                maxLength={6}
                value={pin}
                onChange={(e) => setPin(e.target.value.replace(/\D/g, "").slice(0, 6))}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setRegisterTarget(null); setPin(""); }}>
              Cancel
            </Button>
            <Button onClick={handleRegister} disabled={pin.length !== 6 || checkingId === registerTarget?.id}>
              {checkingId === registerTarget?.id ? "Registering…" : "Register"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Delete confirm */}
      <Dialog open={!!deleteTarget} onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Disconnect {deleteTarget?.display_name}?</DialogTitle>
          </DialogHeader>
          <p className="text-sm text-muted-foreground">
            This removes the channel and{" "}
            <strong>deletes all its conversations and messages</strong>. This cannot be undone.
          </p>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              onClick={handleDelete}
            >
              Disconnect
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
