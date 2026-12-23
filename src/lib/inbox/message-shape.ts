// The ONE list of message fields a browser may receive. Every field is named, so a new column stays on the server until
// someone adds it here on purpose. `provider_message_id` must never be sent: a WhatsApp id carries the student's number.

import type { SendMessageResult } from "./send-message";

export const MESSAGE_COLUMNS =
  "id, direction, author_type, content_text, status, error, provider_timestamp, created_at, attachments, queued_at, provider_message_id";

type Row = Record<string, unknown>;

export function toClientMessage(row: Row, provider: string | null) {
  return {
    id: row.id,
    direction: row.direction,
    author_type: row.author_type,
    content_text: row.content_text,
    status: row.status,
    error: row.error,
    provider_timestamp: row.provider_timestamp,
    created_at: row.created_at,
    // An automatic WhatsApp message the student got. Only sendMessage() stamps queued_at; a team note has neither.
    is_automatic: provider === "whatsapp" && row.author_type === "system" && !!(row.queued_at || row.provider_message_id),
    attachments: (Array.isArray(row.attachments) ? (row.attachments as Row[]) : []).map((a) => ({
      type: a.type,
      path: a.path,
      filename: a.filename,
      size: a.size,
      error: a.error ? (a.error === "not sent" ? "not sent" : "failed") : undefined,
    })),
  };
}

export function toClientSendResult(r: SendMessageResult) {
  return {
    messageId: r.messageId,
    status: r.status,
    ...(r.error !== undefined && { error: r.error }),
    ...(r.retryable !== undefined && { retryable: r.retryable }),
    ...(r.windowClosedAt !== undefined && { windowClosedAt: r.windowClosedAt }),
  };
}
