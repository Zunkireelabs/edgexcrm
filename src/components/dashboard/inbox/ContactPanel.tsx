"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import {
  UserIcon,
  PhoneIcon,
  EnvelopeSimpleIcon,
  ArrowSquareOutIcon,
  UserPlusIcon,
  ArrowsClockwiseIcon,
  UserCircleIcon,
} from "@/components/icons";
import { isWebsiteChat, rowMustAccept } from "@/lib/inbox/claim-rules";
import { cn } from "@/lib/utils";
import { buildLeadFromConversation, conversationContactEmail, type ConversationForLead } from "@/lib/inbox/lead-from-conversation";
import { providerLabel } from "@/lib/inbox/provider-label";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "sonner";
import { WhatsappAiStatus } from "./WhatsappAiStatus";

type ConversationRow = Record<string, unknown>;

interface LeadData {
  id: string;
  first_name: string | null;
  last_name: string | null;
  email: string | null;
  phone: string | null;
  stage_id: string | null;
}

interface ContactPanelProps {
  /** EDGEX-306: the people who can open the Inbox, so the only ones a chat can be assigned to. */
  members?: { user_id: string; name: string }[];
  /** True once `members` was actually read; before that (or after a failed read) nothing is known about the assignee. */
  membersLoaded?: boolean;
  conversation: ConversationRow | null;
  tenantId: string;
  userRole: string;
  onConversationUpdate: () => void;
  /** Name of whoever handles a website chat (the owner). */
  ownerName?: string | null;
  /** False on a website chat the viewer doesn't handle: they can read it, not change it (no lead conversion). Default true. */
  canManage?: boolean;
}

function initials(label: string): string {
  const base = label.includes("@") ? label.split("@")[0] : label;
  const parts = base.trim().split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return base.substring(0, 2).toUpperCase();
}

export function ContactPanel({ conversation, tenantId, userRole, onConversationUpdate, ownerName, canManage = true, members = [], membersLoaded = false }: ContactPanelProps) {
  const [lead, setLead] = useState<LeadData | null>(null);
  const [loadingLead, setLoadingLead] = useState(false);
  const [assigneeId, setAssigneeId] = useState<string | null>(null);
  const [assigning, setAssigning] = useState(false);
  const [togglingAi, setTogglingAi] = useState(false);

  const isAdmin = userRole === "owner" || userRole === "admin";
  const leadId = conversation?.lead_id as string | null;
  const convId = conversation?.id as string | undefined;

  // Keep local assignee in sync with the selected conversation.
  useEffect(() => {
    setAssigneeId((conversation?.assigned_to_user_id as string | null) ?? null);
  }, [conversation]);

  const assignedMember = members.find((m) => m.user_id === assigneeId);

  const handleAssign = async (value: string) => {
    if (!convId) return;
    const newId = value === "unassigned" ? null : value;
    const prev = assigneeId;
    setAssigneeId(newId); // optimistic
    setAssigning(true);
    try {
      const res = await fetch(`/api/v1/inbox/conversations/${convId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          assigned_to_user_id: newId,
          assignee_type: newId ? "human" : "unassigned",
        }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        throw new Error(body?.error?.message);
      }
      toast.success(newId ? "Conversation assigned" : "Conversation unassigned");
      onConversationUpdate();
    } catch (err) {
      setAssigneeId(prev); // revert
      toast.error((err instanceof Error && err.message) || "Couldn't update assignment. Try again.");
    } finally {
      setAssigning(false);
    }
  };
  // Turn the AI on or off for this one chat (the owner or an admin; the server enforces the same rule).
  const handleToggleAi = async (on: boolean) => {
    if (!convId) return;
    setTogglingAi(true);
    try {
      const res = await fetch(`/api/v1/inbox/conversations/${convId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ai_autonomy: on ? "autonomous" : "off" }),
      });
      if (!res.ok) throw new Error("failed");
      toast.success(on ? "AI replies turned on for this chat" : "AI replies turned off for this chat");
      onConversationUpdate();
    } catch {
      toast.error("Couldn't change AI replies. Try again.");
    } finally {
      setTogglingAi(false);
    }
  };
  const displayName = (conversation?.contact_display_name as string | null)
    ?? (conversation?.contact_phone as string | null)
    ?? "Unknown contact";

  useEffect(() => {
    let cancelled = false;
    if (!leadId) {
      setLead(null);
      return;
    }
    setLoadingLead(true);
    fetch(`/api/v1/leads/${leadId}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => { if (!cancelled) setLead(json?.data ?? null); })
      .catch(() => { if (!cancelled) setLead(null); })
      .finally(() => { if (!cancelled) setLoadingLead(false); });
    return () => { cancelled = true; };
  }, [leadId]);

  const handleConvertToLead = async () => {
    if (!conversation) return;

    // Name, phone, and (for website chat) email + source come from one tested helper.
    const leadFields = buildLeadFromConversation({
      provider: conversation.provider as string,
      contact_display_name: conversation.contact_display_name as string | null,
      contact_phone: conversation.contact_phone as string | null,
      meta: conversation.meta as ConversationForLead["meta"],
    });

    const res = await fetch("/api/v1/leads", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tenant_id: tenantId,
        ...leadFields,
        is_final: true,
      }),
    });

    if (!res.ok) {
      toast.error("Couldn't create lead. Try again.");
      return;
    }

    const json = await res.json() as { data: { id: string } };
    const newLeadId = json.data?.id;
    if (!newLeadId) return;

    // Link conversation to new lead
    const convId = conversation.id as string;
    await fetch(`/api/v1/inbox/conversations/${convId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ lead_id: newLeadId }),
    });

    toast.success("Lead created and linked");
    onConversationUpdate();
  };

  if (!conversation) {
    return (
      <div className="flex flex-col items-center justify-center h-full text-muted-foreground text-sm gap-1 px-4">
        <UserIcon className="w-8 h-8 opacity-30" />
        <p>Select a conversation</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full overflow-y-auto">
      {/* Contact header */}
      <div className="p-4 border-b">
        <div className="flex flex-col items-center gap-2 py-2">
          <div className="w-12 h-12 rounded-full bg-gray-100 flex items-center justify-center">
            <UserIcon className="w-6 h-6 text-gray-400" />
          </div>
          <p className="font-semibold text-sm text-center">{displayName}</p>
          {(conversation.contact_phone as string | null) && (
            <div className="flex items-center gap-1 text-xs text-muted-foreground">
              <PhoneIcon className="w-3 h-3" />
              <span>{conversation.contact_phone as string}</span>
            </div>
          )}
          {conversationContactEmail(conversation.meta as ConversationForLead["meta"]) && (
            <div className="flex items-center gap-1 text-xs text-muted-foreground">
              <EnvelopeSimpleIcon className="w-3 h-3" />
              <span>{conversationContactEmail(conversation.meta as ConversationForLead["meta"])}</span>
            </div>
          )}
          <Badge variant="outline" className="text-xs">
            {providerLabel(conversation.provider as string)}
          </Badge>
        </div>
      </div>

      {/* Lead linkage */}
      <div className="p-4 border-b">
        <p className="mb-2 text-[14px] font-medium leading-5 text-black/[.63]">
          Linked lead
        </p>

        {loadingLead ? (
          <div className="flex items-center gap-1 text-xs text-muted-foreground">
            <ArrowsClockwiseIcon className="w-3 h-3 animate-spin" />
            Loading…
          </div>
        ) : lead ? (
          <div className="flex flex-col gap-1.5">
            <p className="text-sm font-medium">
              {[lead.first_name, lead.last_name].filter(Boolean).join(" ") || "Unnamed lead"}
            </p>
            {lead.email && <p className="text-xs text-muted-foreground">{lead.email}</p>}
            {lead.phone && (
              <div className="flex items-center gap-1 text-xs text-muted-foreground">
                <PhoneIcon className="w-3 h-3" />
                <span>{lead.phone}</span>
              </div>
            )}
            <Link
              href={`/leads/${lead.id}`}
              className="flex items-center gap-1 text-xs text-primary hover:underline mt-1"
            >
              View lead <ArrowSquareOutIcon className="w-3 h-3" />
            </Link>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {leadId ? (
              // Linked to a lead this viewer can't open (it belongs to someone else): say so, never offer to create a duplicate.
              <p className="text-xs text-muted-foreground" data-linked-hidden>Linked to a lead owned by someone else</p>
            ) : (
              <>
                <p className="text-xs text-muted-foreground">Not linked to a lead</p>
                {canManage ? (
                  <Button
                    size="sm"
                    variant="outline"
                    className="w-full text-xs h-7 gap-1"
                    onClick={handleConvertToLead}
                  >
                    <UserPlusIcon className="w-3 h-3" />
                    Convert to lead
                  </Button>
                ) : (
                  <p className="text-xs text-muted-foreground" data-accept-first>
                    Only the person handling this chat can turn it into a lead.
                  </p>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* Conversation metadata */}
      <div className="p-4">
        <p className="mb-2 text-[14px] font-medium leading-5 text-black/[.63]">
          Conversation
        </p>

        {/* Assigned to */}
        <div className="mb-3">
          <p className="text-xs text-muted-foreground mb-1.5">
            {rowMustAccept(conversation) ? "Handled by" : "Assigned to"}
          </p>
          {rowMustAccept(conversation) ? (
            // A website chat changes hands only through Accept / Hand over / Take over (they leave a note and notify
            // the new owner), so this is a read-only line, not a free picker.
            <div className="flex items-center gap-2 text-sm" data-handled-by>
              <UserCircleIcon className="h-4 w-4 text-muted-foreground" />
              {assigneeId ? (
                <span className="font-medium truncate">{ownerName || "A teammate"}</span>
              ) : (
                <span className="text-muted-foreground">Waiting to be accepted</span>
              )}
            </div>
          ) : isAdmin ? (
            <Select
              value={assigneeId || "unassigned"}
              onValueChange={handleAssign}
              disabled={assigning}
            >
              <SelectTrigger className="h-8 text-sm">
                <SelectValue placeholder="Unassigned" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="unassigned">
                  <span className="text-muted-foreground">Unassigned</span>
                </SelectItem>
                {/* A current assignee who can't use the Inbox any more still shows as the value. */}
                {assigneeId && !assignedMember && (
                  <SelectItem value={assigneeId} disabled>
                    <span className="text-muted-foreground">{membersLoaded ? "Can't use the Inbox" : "Assigned"}</span>
                  </SelectItem>
                )}
                {members.map((m) => (
                  <SelectItem key={m.user_id} value={m.user_id}>
                    <div className="flex items-center gap-2">
                      <div className="h-5 w-5 rounded-full bg-primary/10 flex items-center justify-center">
                        <span className="text-[10px] font-medium text-primary">{initials(m.name)}</span>
                      </div>
                      <span className="truncate">{m.name}</span>
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : assignedMember ? (
            <div className="flex items-center gap-2">
              <div className="h-6 w-6 rounded-full bg-primary/10 flex items-center justify-center">
                <span className="text-[10px] font-medium text-primary">
                  {initials(assignedMember.name)}
                </span>
              </div>
              <span className="text-sm font-medium truncate">
                {assignedMember.name}
              </span>
            </div>
          ) : (
            <div className="flex items-center gap-2 text-muted-foreground">
              <UserCircleIcon className="h-4 w-4" />
              <span className="text-sm">{assigneeId ? "Assigned" : "Unassigned"}</span>
            </div>
          )}
        </div>

        <div className="flex flex-col gap-1.5 text-xs">
          <div className="flex justify-between">
            <span className="text-muted-foreground">Status</span>
            <Badge variant="outline" className="text-xs h-5 px-1.5">
              {conversation.status as string}
            </Badge>
          </div>
          {conversation.provider === "whatsapp" && rowMustAccept(conversation) ? (
            <WhatsappAiStatus conversation={conversation} onChanged={onConversationUpdate} />
          ) : (
          <div className="flex justify-between items-center">
            <span className="text-muted-foreground">AI mode</span>
            {isWebsiteChat(conversation.provider as string | null) && canManage && (conversation.ai_autonomy === "autonomous" || conversation.ai_autonomy === "off") ? (
              <button
                type="button"
                role="switch"
                aria-checked={conversation.ai_autonomy === "autonomous"}
                aria-label="AI replies for this chat"
                disabled={togglingAi}
                data-ai-switch
                onClick={() => void handleToggleAi(conversation.ai_autonomy !== "autonomous")}
                className={cn(
                  "text-xs px-2 py-0.5 rounded-full font-medium border",
                  conversation.ai_autonomy === "autonomous" ? "bg-blue-100 text-blue-800 border-blue-200" : "bg-muted text-muted-foreground"
                )}
              >
                {conversation.ai_autonomy === "autonomous" ? "AI replying" : "AI off"}
              </button>
            ) : (
              <span className="text-foreground">{conversation.ai_autonomy as string}</span>
            )}
          </div>
          )}
          {(conversation.meta as { needs_human?: unknown } | null)?.needs_human ? (
            <div className="rounded-md bg-red-50 text-red-800 px-2 py-1" data-needs-human>
              {(conversation.meta as { needs_human?: { reason?: unknown } }).needs_human?.reason === "asked_for_person" ? "They asked to talk to a counselor." : "The AI could not answer this. A person needs to reply."}
            </div>
          ) : null}
          {(conversation.stage_tag as string | null) && (
            <div className="flex justify-between">
              <span className="text-muted-foreground">Stage</span>
              <span className="text-foreground">{conversation.stage_tag as string}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
