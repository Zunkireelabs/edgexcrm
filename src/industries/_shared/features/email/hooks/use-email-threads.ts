"use client";

import { useState, useEffect, useCallback } from "react";

/** What the history shows about a file that went with an email: its name, never its content. */
export interface EmailAttachmentInfo {
  filename: string;
  size?: number;
  /** Outbound only: "edgex" (a saved document of the student) or "computer" (picked from the sender's computer, not stored in EdgeX). */
  source?: "edgex" | "computer";
}

export interface Email {
  id: string;
  direction: "outbound" | "inbound";
  /** 'gmail' | 'edgex_native' | 'resend' — 'resend' marks a message sent from the company address. */
  provider?: string;
  from_email: string;
  from_name: string | null;
  to_emails: string[];
  cc_emails: string[];
  subject: string;
  body_html: string;
  sent_at: string | null;
  received_at: string | null;
  read_at: string | null;
  sender_user_id: string | null;
  in_reply_to: string | null;
  rfc_references: string[];
  rfc_message_id: string | null;
  gmail_message_id: string;
  /** Files that went with this email (names only). Absent/empty for emails without any. */
  attachments?: EmailAttachmentInfo[] | null;
}

export interface EmailThread {
  id: string;
  /** Null for threads that don't belong to a connected Gmail (company-sender and inbound-only threads). */
  connected_email_account_id: string | null;
  gmail_thread_id: string;
  lead_id: string | null;
  contact_id: string | null;
  subject: string;
  last_message_at: string;
  message_count: number;
  emails: Email[];
  created_at: string;
  updated_at: string;
}

export function useEmailThreads(leadId: string) {
  const [threads, setThreads] = useState<EmailThread[]>([]);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    if (!leadId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const res = await fetch(`/api/v1/email/threads?lead_id=${encodeURIComponent(leadId)}`);
      if (res.ok) {
        const json = await res.json();
        // Sort embedded messages oldest→newest per thread
        const sorted: EmailThread[] = (json.data ?? []).map((t: EmailThread) => ({
          ...t,
          emails: [...t.emails].sort((a, b) => {
            const aTime = a.sent_at ?? a.received_at ?? "";
            const bTime = b.sent_at ?? b.received_at ?? "";
            return aTime.localeCompare(bTime);
          }),
        }));
        setThreads(sorted);
      }
    } finally {
      setLoading(false);
    }
  }, [leadId]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { threads, setThreads, loading, refresh };
}
