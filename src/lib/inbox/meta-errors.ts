// Plain-English reasons for WhatsApp Cloud API (Meta Graph) errors, for counselors.
// Idea from wacrm (src/lib/whatsapp/meta-error-explain.ts), wacrm © Arnas Donauskas, MIT. Written fresh for EdgeX.
// Pure (no imports): safe to use on the client too (MessageThread's Retry button).

export interface ExplainedMetaError {
  code: number | null;
  message: string;
  retryable: boolean;
}

export class MetaSendError extends Error {
  code: number | null;
  retryable: boolean;
  constructor(e: ExplainedMetaError) {
    super(e.message);
    this.name = "MetaSendError";
    this.code = e.code;
    this.retryable = e.retryable;
  }
}

// Meta: temporary or rate-limit problems. Everything else (incl. 131049 and 131050, "do not retry") is final.
const RETRYABLE = new Set([2, 4, 80007, 130429, 131000, 131016, 131056, 133004]);

const TEMPORARY = "WhatsApp had a temporary problem. Retry in a moment.";

const MESSAGES: Record<number, string> = {
  131047: "More than 24 hours since the student last messaged. WhatsApp only allows an approved template now.",
  131026: "WhatsApp couldn't deliver to this number (not on WhatsApp, or can't receive messages).",
  0: "The WhatsApp connection's access token is expired or invalid. Ask an admin to reconnect it in Settings.",
  190: "The WhatsApp connection's access token is expired or invalid. Ask an admin to reconnect it in Settings.",
  3: "The WhatsApp connection is missing a permission. Ask an admin to check it in Settings.",
  10: "The WhatsApp connection is missing a permission. Ask an admin to check it in Settings.",
  200: "The WhatsApp connection is missing a permission. Ask an admin to check it in Settings.",
  131005: "The WhatsApp connection is missing a permission. Ask an admin to check it in Settings.",
  131042: "WhatsApp payment problem on the business account. Ask an admin to check billing in Meta.",
  131045: "This WhatsApp number isn't registered yet. Ask an admin to check the connection.",
  133010: "This WhatsApp number isn't registered yet. Ask an admin to check the connection.",
  133016: "Too many registration attempts. Meta blocks new attempts for 72 hours.",
  4: "Sending too fast. Wait a moment and retry.",
  80007: "Sending too fast. Wait a moment and retry.",
  130429: "Sending too fast. Wait a moment and retry.",
  131056: "Sending too fast. Wait a moment and retry.",
  2: TEMPORARY,
  131000: TEMPORARY,
  131016: TEMPORARY,
  133004: TEMPORARY,
  131048: "This number is restricted for sending too much spam-reported messaging.",
  131049: "Meta held this message back to protect engagement. Don't resend for 24 hours.",
  131050: "The student has stopped marketing messages from this business.",
  368: "The WhatsApp business account is restricted by Meta.",
  131031: "The WhatsApp business account is restricted by Meta.",
  131057: "The WhatsApp business account is in maintenance. Try later.",
  131051: "This kind of message or file can't be sent on WhatsApp.",
  131052: "This kind of message or file can't be sent on WhatsApp.",
  131053: "This kind of message or file can't be sent on WhatsApp.",
  100: "WhatsApp rejected the message as invalid.",
  131008: "WhatsApp rejected the message as invalid.",
  131009: "WhatsApp rejected the message as invalid.",
  131021: "WhatsApp rejected the message as invalid.",
};

export function isRetryableCode(code: number | null): boolean {
  return code !== null && RETRYABLE.has(code);
}

/** The counselor-facing wording for a Meta code; `fallbackTitle` is Meta's own title/message. Null when neither helps. */
export function messageForCode(code: number | null, fallbackTitle?: string | null): string | null {
  if (code !== null) {
    if (MESSAGES[code]) return MESSAGES[code];
    if (code >= 132000 && code <= 132016) return `Template problem: ${fallbackTitle || "rejected by WhatsApp"}.`;
  }
  return fallbackTitle || null;
}

export function explainMetaError(httpStatus: number, body: unknown): ExplainedMetaError {
  let parsed = body;
  if (typeof body === "string") {
    try {
      parsed = JSON.parse(body);
    } catch {
      parsed = null;
    }
  }
  const err = (parsed as { error?: { code?: unknown; message?: unknown; error_data?: { details?: unknown } } } | null)?.error;
  const code = typeof err?.code === "number" ? err.code : null;
  const metaMessage =
    (typeof err?.message === "string" && err.message) ||
    (typeof err?.error_data?.details === "string" && err.error_data.details) ||
    null;

  if (code === null && httpStatus >= 500) return { code: null, message: TEMPORARY, retryable: true };

  return {
    code,
    message: messageForCode(code, metaMessage) ?? `WhatsApp send failed (HTTP ${httpStatus}).`,
    retryable: isRetryableCode(code),
  };
}

/** What goes into messages.error: "[<code>] <message>", so the code survives for the Retry decision. */
export function formatStoredError(code: number | null, message: string): string {
  return code === null ? message : `[${code}] ${message}`;
}

function storedCode(stored: string | null | undefined): number | null {
  const m = /^\[(\d+)\]/.exec(stored ?? "");
  return m ? Number(m[1]) : null;
}

/** True only when a stored error carries a retryable Meta code. */
// Also true for a failed-status webhook's code: Meta reported it undelivered, so a retry can't double-send.
export function isRetryableStoredError(stored: string | null | undefined): boolean {
  return isRetryableCode(storedCode(stored));
}

/** The stored error without its "[code] " prefix, for display. */
export function displayStoredError(stored: string | null | undefined): string {
  return (stored ?? "").replace(/^\[\d+\]\s*/, "");
}
