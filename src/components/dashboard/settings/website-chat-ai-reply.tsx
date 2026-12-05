"use client";

// "AI replies" part of the Website chat card (Admizz only). The Admizz AI answers visitors until a counsellor accepts the chat.
// Hidden unless the server is set up for it and this tenant is allowed (the card's GET says so in `aiReply.available`).

import { useState } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";

const API_PATH = "/api/v1/inbox/website-chat/ai-reply";

const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** Same defaults the server uses when nothing is saved (ai-reply/office-hours.ts). Sadin confirms the real hours. */
const DEFAULT_HOURS: OfficeHoursInput = { timezone: "Asia/Kathmandu", days: [0, 1, 2, 3, 4, 5], open: "10:00", close: "18:00" };

export interface OfficeHoursInput {
  timezone: string;
  days: number[];
  open: string;
  close: string;
}

export interface AiReplyInitial {
  available: boolean;
  enabled: boolean;
  siteId: string;
  officeHours?: OfficeHoursInput;
}

export function WebsiteChatAiReply({ initial }: { initial?: AiReplyInitial }) {
  const [enabled, setEnabled] = useState(initial?.enabled ?? false);
  const [siteId, setSiteId] = useState(initial?.siteId ?? "");
  const [hours, setHours] = useState<OfficeHoursInput>(initial?.officeHours ?? DEFAULT_HOURS);
  const [busy, setBusy] = useState(false);

  if (!initial?.available) return null;

  const save = async () => {
    setBusy(true);
    try {
      const res = await fetch(API_PATH, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled, siteId, officeHours: hours }) });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        const detail = Object.values(json?.error?.details ?? {}).flat()[0] as string | undefined;
        throw new Error(detail ?? json?.error?.message ?? "Couldn't save AI replies. Try again.");
      }
      toast.success("AI replies saved");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't save AI replies. Try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 border-t pt-4" data-ai-replies>
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-medium">AI replies</h3>
          <p className="text-xs text-muted-foreground">
            The Admizz AI answers visitors right away. When an assignee clicks Accept, the AI stops. If it can&apos;t answer, or the visitor asks
            for a person, it tells them someone will reply and marks the chat &ldquo;Needs a human&rdquo;.
          </p>
        </div>
        <Switch checked={enabled} onCheckedChange={setEnabled} aria-label="AI replies" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="ai-site-id" className="text-xs">Admizz AI site ID</Label>
        <Input id="ai-site-id" value={siteId} onChange={(e) => setSiteId(e.target.value)} placeholder="the site ID from the Admizz AI" />
      </div>
      <div className="space-y-2" data-office-hours>
        <Label className="text-xs">Office hours</Label>
        <p className="text-xs text-muted-foreground">
          Outside these hours the automatic messages say &ldquo;We&apos;re closed now&rdquo; and when a counsellor will reply, and the chat shows &ldquo;away&rdquo;.
        </p>
        <div className="flex flex-wrap gap-3">
          {DAY_LABELS.map((label, day) => (
            <label key={label} className="flex items-center gap-1 text-xs">
              <input
                type="checkbox"
                checked={hours.days.includes(day)}
                onChange={(e) => setHours((h) => ({ ...h, days: e.target.checked ? [...h.days, day].sort((a, b) => a - b) : h.days.filter((d) => d !== day) }))}
                aria-label={label}
              />
              {label}
            </label>
          ))}
        </div>
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <Label htmlFor="office-open" className="text-xs">Opens</Label>
            <Input id="office-open" type="time" value={hours.open} onChange={(e) => setHours((h) => ({ ...h, open: e.target.value }))} className="w-32" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="office-close" className="text-xs">Closes</Label>
            <Input id="office-close" type="time" value={hours.close} onChange={(e) => setHours((h) => ({ ...h, close: e.target.value }))} className="w-32" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="office-tz" className="text-xs">Time zone</Label>
            <Input id="office-tz" value={hours.timezone} onChange={(e) => setHours((h) => ({ ...h, timezone: e.target.value }))} placeholder="Asia/Kathmandu" className="w-48" />
          </div>
        </div>
      </div>
      <Button size="sm" disabled={busy} onClick={() => void save()}>
        {busy ? "Saving…" : "Save AI replies"}
      </Button>
    </div>
  );
}
