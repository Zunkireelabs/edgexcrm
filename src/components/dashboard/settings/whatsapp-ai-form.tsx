"use client";

// "AI replies on WhatsApp" for one channel (EDGEX-291). Admins only; the numbers come from the admin-only part of GET /inbox/channels.

import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { WhatsappAiConfig } from "@/lib/inbox/whatsapp-ai-config";

interface Props {
  channelId: string;
  initial: WhatsappAiConfig;
  onSaved: () => void;
  apiErrorText: (json: unknown, fallback: string) => string;
}

export function WhatsappAiForm({ channelId, initial, onSaved, apiErrorText }: Props) {
  const [mode, setMode] = useState<WhatsappAiConfig["mode"]>(initial.mode);
  const [siteId, setSiteId] = useState(initial.siteId);
  const [siteHost, setSiteHost] = useState(initial.siteHost);
  const [numbers, setNumbers] = useState(initial.testNumbers.map((n) => `+${n}`).join("\n"));
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const res = await fetch(`/api/v1/inbox/channels/${channelId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ whatsapp_ai: { mode, siteId: siteId.trim(), siteHost: siteHost.trim(), testNumbers: numbers.split("\n").map((n) => n.trim()).filter(Boolean) } }),
      });
      if (!res.ok) throw new Error(apiErrorText(await res.json().catch(() => null), "Couldn't save the AI settings"));
      toast.success(mode === "test" ? "AI replies are on for your test numbers" : "AI replies on WhatsApp are off");
      onSaved();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't save the AI settings");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-2 rounded-md border bg-muted/30 p-3" data-whatsapp-ai-form>
      <p className="text-xs font-medium">AI replies on WhatsApp</p>
      <Select value={mode} onValueChange={(v) => setMode(v as WhatsappAiConfig["mode"])}>
        <SelectTrigger className="h-8 text-xs" aria-label="AI replies on WhatsApp"><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value="off">Off</SelectItem>
          <SelectItem value="test">Test numbers only</SelectItem>
        </SelectContent>
      </Select>
      {mode === "test" && (
        <>
          <div className="space-y-1">
            <Label htmlFor={`wa-ai-site-${channelId}`} className="text-xs">Site ID</Label>
            <Input id={`wa-ai-site-${channelId}`} className="h-8 text-xs" value={siteId} onChange={(e) => setSiteId(e.target.value)} placeholder="admizz-test" />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`wa-ai-host-${channelId}`} className="text-xs">Website</Label>
            <Input id={`wa-ai-host-${channelId}`} className="h-8 text-xs" value={siteHost} onChange={(e) => setSiteHost(e.target.value)} placeholder="admizzeducation.com" />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`wa-ai-numbers-${channelId}`} className="text-xs">Test numbers, one per line, with country code</Label>
            <Textarea id={`wa-ai-numbers-${channelId}`} className="min-h-[64px] text-xs" value={numbers} onChange={(e) => setNumbers(e.target.value)} placeholder="+977 98XXXXXXXX" />
          </div>
          <p className="text-[11px] text-muted-foreground">Only these numbers get an AI reply, from your website&apos;s own text. Everyone else is answered by your team.</p>
        </>
      )}
      <Button type="button" size="sm" variant="outline" disabled={saving} onClick={() => void save()}>{saving ? "Saving…" : "Save"}</Button>
    </div>
  );
}
