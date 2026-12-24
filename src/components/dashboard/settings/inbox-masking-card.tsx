"use client";

// EDGEX-307/308: the owner's Inbox privacy switches (mask phones and emails; let everyone see every WhatsApp chat).
// Admins see them, only the owner changes them.

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Switch } from "@/components/ui/switch";

interface MaskingSetting {
  enabled: boolean;
  all_whatsapp: boolean;
  can_change: boolean;
  available: boolean;
  channels_without_accept: string[];
}

export function InboxMaskingCard() {
  const [setting, setSetting] = useState<MaskingSetting | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch("/api/v1/inbox/masking")
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((json) => setSetting(json.data))
      .catch(() => toast.error("Couldn't load the Inbox privacy setting. Try again."));
  }, []);

  if (!setting?.available) return null;

  async function change(patch: { enabled: boolean } | { all_whatsapp: boolean }, done: string) {
    setSaving(true);
    try {
      const res = await fetch("/api/v1/inbox/masking", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(patch),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        toast.error(json?.error?.message ?? "Couldn't save the setting. Try again.");
        return;
      }
      setSetting((s) => s && { ...s, ...patch });
      toast.success(done);
    } catch {
      toast.error("Couldn't save the setting. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="border rounded-lg p-6 space-y-2">
      <div className="flex items-center justify-between gap-4">
        <h2 className="font-semibold" id="inbox-masking-label">Hide students&apos; contact details in the Inbox</h2>
        <Switch
          aria-labelledby="inbox-masking-label"
          checked={setting.enabled}
          disabled={saving || !setting.can_change}
          onCheckedChange={(enabled) =>
            change({ enabled }, enabled ? "Contact details are now hidden in the Inbox" : "Contact details are now shown in the Inbox")
          }
        />
      </div>
      <p className="text-xs text-muted-foreground">
        Only owners, admins and the lead&apos;s assigned counselor see full phone numbers and emails.
        {!setting.can_change && " Only the owner can change this."}
      </p>
      <div className="flex items-center justify-between gap-4 pt-4">
        <h3 className="font-semibold" id="inbox-all-whatsapp-label">Let everyone with the Inbox see every WhatsApp chat</h3>
        <Switch
          aria-labelledby="inbox-all-whatsapp-label"
          checked={setting.all_whatsapp}
          // Without masking it can't be turned on, but can always be turned off.
          disabled={saving || !setting.can_change || (!setting.enabled && !setting.all_whatsapp)}
          onCheckedChange={(all_whatsapp) =>
            change({ all_whatsapp }, all_whatsapp ? "Everyone with the Inbox can now see every WhatsApp chat" : "WhatsApp chats are limited again")
          }
        />
      </div>
      <p className="text-xs text-muted-foreground">
        Phone numbers and emails stay hidden. Only the person who accepts a chat can reply. This applies to every branch and
        position with the Inbox, not only one branch.
        {!setting.enabled && " It has no effect while contact details are shown."}
      </p>
      {setting.channels_without_accept.length > 0 && (
        <p className="text-xs text-amber-700 dark:text-amber-400">
          &quot;Must accept&quot; is off for {setting.channels_without_accept.join(", ")}. Turn it on first, or only owners, admins
          and the lead&apos;s counselor will be able to open files from most chats. Seeing every WhatsApp chat doesn&apos;t cover
          these channels either.
        </p>
      )}
    </div>
  );
}
