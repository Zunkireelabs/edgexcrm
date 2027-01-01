// Shared client-side row shapes mirroring migration 214
// (supabase/migrations/214_email_blasts.sql) and the email_messages table
// from migration 211. No `zod` here on purpose — these describe API-response
// shapes the UI trusts, not user input to validate. Mirrors
// src/industries/_shared/features/sms/lib/types.ts.

import type { FilterTree } from "@/lib/filters/types";

export type EmailBlastStatus =
  | "draft"
  | "scheduled"
  | "queued"
  | "sending"
  | "throttled"
  | "sent"
  | "partially_failed"
  | "failed"
  | "cancelled";

export interface BlastDesign {
  design: string;
  eyebrow: string;
  heading: string;
  body_html: string;
  cta_label: string;
  cta_url: string;
  signoff: string;
}

export interface EmailBlastRow {
  id: string;
  tenant_id: string;
  name: string;
  subject_template: string;
  body_template: string;
  from_name_override: string | null;
  audience_filter: FilterTree | null;
  audience_snapshot_count: number | null;
  status: EmailBlastStatus;
  scheduled_for: string | null;
  scheduled_by: string | null;
  /** Words for a ready-made design; null = own HTML. */
  design: BlastDesign | null;
  failure_reason: string | null;
  /** Added by GET /email-blasts/[id] for a scheduled campaign. */
  scheduled_by_name?: string | null;
  recipients_total: number;
  recipients_sent: number;
  recipients_failed: number;
  recipients_suppressed: number;
  created_by: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export type EmailMessageStatus = "queued" | "sending" | "sent" | "delivered" | "failed" | "suppressed" | "bounced" | "complained" | "cancelled";

// Row shape returned by GET /api/v1/email-blasts/[id]/messages — a narrower
// projection than the full email_messages row.
export interface EmailBlastRecipientRow {
  id: string;
  lead_id: string | null;
  to_email: string;
  status: EmailMessageStatus;
  error_code: string | null;
  error_message: string | null;
  sent_at: string | null;
  delivered_at: string | null;
  bounced_at: string | null;
}

export interface EmailBlastPreviewResponse {
  audience: {
    matched: number;
    sendable: number;
    excluded: { noEmail: number; malformed: number; suppressed: number; duplicateEmail: number };
  };
  message: { personalized: boolean };
  sender: { from: string; replyTo: string | null };
  cap: { dailyCap: number; sentToday: number; remaining: number; overCapBy: number; willThrottle: boolean };
  samples: { subject: string; bodyHtml: string }[];
}

export interface EmailBlastAudienceCountResponse {
  matched: number;
  sendable: number;
  excluded: { noEmail: number; malformed: number; suppressed: number; duplicateEmail: number };
  sampleNames: string[];
}

export interface EmailBlastAudiencePreviewRow {
  leadId: string;
  name: string;
  email: string;
  source: string | null;
}

export interface EmailBlastAudiencePreviewResponse {
  rows: EmailBlastAudiencePreviewRow[];
  page: number;
  pageSize: number;
  total: number;
}

// GET /api/v1/email-blasts/settings response shape (F4,
// docs/BLAST-F3-F4-FIX-BRIEF.md). Mirrors SmsSettings' max_recipients_per_blast
// field, plus (Outreach bulk enroll, Phase 2c) the tenant's daily send limit.
// bulk_email_enabled (migration 211) is still ops-managed, not editable here.
export interface EmailBlastSettings {
  max_recipients_per_blast: number;
  daily_send_cap?: number;
  daily_send_cap_min?: number;
  daily_send_cap_max?: number;
}
