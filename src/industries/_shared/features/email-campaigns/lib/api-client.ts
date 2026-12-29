"use client";

// Thin wrapper around fetch() for the /api/v1/email-blasts/* envelope
// ({ data } / { data, meta } / { error: { code, message, details } }) —
// mirrors src/industries/_shared/features/sms/lib/api-client.ts.

export class EmailBlastApiError extends Error {
  constructor(
    message: string,
    public readonly code?: string,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "EmailBlastApiError";
  }
}

interface Envelope<T> {
  data?: T;
  meta?: { page: number; pageSize: number; total: number; totalPages: number };
  error?: { code: string; message: string; details?: Record<string, unknown> };
}

const TOO_LONG_LABELS: Record<string, string> = { name: "Campaign name", subject_template: "Subject", from_name_override: "From name" };
const BAD_FILTER = "The audience filter is not valid. Check it and try again.";

/** The sentence for one field, or null when there is nothing readable to say about it. Never names a technical field. */
function sentence(path: string, field: string, message: string): string | null {
  if (field === "design" || field === "send_at_local") return message;
  if (TOO_LONG_LABELS[field] && message.startsWith("Must be at most")) return `${TOO_LONG_LABELS[field]}: ${message}`;
  // Audience and preview routes report a bad filter under the filter's own field name (email, stage, name…).
  const filterRoute = /\/(preview|audience-count|audience-preview)$/.test(path);
  if (field === "audience_filter" || (filterRoute && field !== "subject_template" && field !== "body_template")) return BAD_FILTER;
  if (field === "subject_template" && message.endsWith("is required")) return "Write a subject first.";
  if (field === "body_template" && message.endsWith("is required")) return "Write your message first.";
  // Send and schedule check subject and message together. Elsewhere `body` means the request itself.
  if (field === "body" && /\/(send|schedule)$/.test(path)) return "Write a subject and a message first.";
  return null;
}

/** The server's validation details in plain words, or null to keep its message. */
function plainValidationMessage(url: string, details: unknown): string | null {
  if (!details || typeof details !== "object") return null;
  const path = url.split("?")[0];
  const said = new Set<string>();
  for (const [field, messages] of Object.entries(details)) {
    if (!Array.isArray(messages)) continue;
    for (const message of messages) {
      const text = typeof message === "string" && message.trim() ? sentence(path, field, message) : null;
      if (text) said.add(text);
    }
  }
  if (said.size < 2) return [...said][0] ?? null;
  return [...said].map((s) => (/[.!?]$/.test(s) ? s : `${s}.`)).join(" ");
}

async function unwrap<T>(url: string, res: Response): Promise<{ data: T; meta?: Envelope<T>["meta"] }> {
  const json = (await res.json().catch(() => ({}))) as Envelope<T>;
  if (!res.ok || json.error) {
    const plain = json.error?.code === "VALIDATION_ERROR" ? plainValidationMessage(url, json.error.details) : null;
    throw new EmailBlastApiError(plain ?? json.error?.message ?? `Request failed (${res.status})`, json.error?.code, json.error?.details);
  }
  return { data: json.data as T, meta: json.meta };
}

export async function emailBlastGet<T>(url: string): Promise<{ data: T; meta?: Envelope<T>["meta"] }> {
  const res = await fetch(url);
  return unwrap<T>(url, res);
}

export async function emailBlastSend<T>(url: string, method: "POST" | "PATCH" | "DELETE", body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body !== undefined ? { "Content-Type": "application/json" } : undefined,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const { data } = await unwrap<T>(url, res);
  return data;
}
