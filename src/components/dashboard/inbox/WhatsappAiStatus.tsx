"use client";

// The contact panel's "AI replying / AI off" line for a WhatsApp chat, with "Give back to AI" when the server says this person may.

import { useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { cn } from "@/lib/utils";

interface Props {
  conversation: Record<string, unknown>;
  onChanged: () => void;
}

export function WhatsappAiStatus({ conversation, onChanged }: Props) {
  const id = conversation.id as string;
  const on = conversation.ai_autonomy === "autonomous";
  const owner = (conversation.assigned_to_user_id as string | null) ?? null;
  const status = conversation.status as string;
  // Both remember WHICH chat state they were for, so selecting another chat (or a change to this one) drops them by itself.
  const key = `${id}|${on}|${owner}|${status}`;
  const [allowedFor, setAllowedFor] = useState<string | null>(null);
  const [askingFor, setAskingFor] = useState<string | null>(null);

  // Whether the button shows is the server's answer, asked again whenever the chat, its owner, its status or its AI changes.
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/v1/inbox/conversations/${id}/give-back`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => { if (!cancelled) setAllowedFor(json?.data?.allowed === true ? key : null); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [id, key]);

  // Throws on failure, so the confirm box stays open.
  const giveBack = async () => {
    let res: Response;
    try {
      res = await fetch(`/api/v1/inbox/conversations/${id}/give-back`, { method: "POST" });
    } catch (err) {
      toast.error("Couldn't give the chat back. Please try again.");
      throw err;
    }
    if (!res.ok) {
      const json = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
      toast.error(json?.error?.message ?? "Couldn't give the chat back. Please try again.");
      onChanged();
      throw new Error(String(res.status));
    }
    toast.success("The AI will answer this student's next message");
    onChanged();
  };

  return (
    <>
      <div className="flex justify-between items-center">
        <span className="text-muted-foreground">AI mode</span>
        <span data-whatsapp-ai-state className={cn("text-xs px-2 py-0.5 rounded-full font-medium border", on ? "bg-blue-100 text-blue-800 border-blue-200" : "bg-muted text-muted-foreground")}>
          {on ? "AI replying" : "AI off"}
        </span>
      </div>
      {allowedFor === key && (
        <Button type="button" size="sm" variant="outline" className="h-7 text-xs" onClick={() => setAskingFor(key)} data-give-back>
          Give back to AI
        </Button>
      )}
      <ConfirmDialog
        open={askingFor === key}
        onOpenChange={(open) => setAskingFor(open ? key : null)}
        title="Give back to AI"
        description="The AI will answer this student again, and you'll stop handling the chat."
        confirmLabel="Give back"
        tone="default"
        showKeyHint={false}
        onConfirm={giveBack}
      />
    </>
  );
}
