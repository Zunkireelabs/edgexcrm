// WhatsApp connection check (read-only) and the explicit "register number" admin action.
// The check never changes anything on Meta's side or the channel's status. The register PIN is never logged, stored or returned.

import { GRAPH_API_BASE } from "./graph-api";
import { explainMetaError } from "./meta-errors";

export interface WhatsAppHealth {
  ok: boolean;
  checked_at: string;
  display_phone_number: string | null;
  verified_name: string | null;
  name_status: string | null;
  quality_rating: string | null;
  code_verification_status: string | null;
  status: string | null;
  connected: boolean;
  /** Apps subscribed to the WhatsApp Business Account; null when no WABA id is set (or that call failed). */
  subscribed_apps: string[] | null;
  /** Plain-English reason the check failed, else null. */
  last_error: string | null;
  /** Meta's error code for the last failure (lets the connect route refuse a bad token or ID). */
  last_error_code: number | null;
}

const PHONE_FIELDS = "display_phone_number,verified_name,quality_rating,code_verification_status,status,name_status";

type GraphResult = { ok: true; data: unknown } | { ok: false; code: number | null; message: string };

// One Graph call: token only in the header, Meta's errors in plain words, and the token scrubbed from them even if Meta
// echoes it back.
async function graphRequest(method: "GET" | "POST" | "DELETE", url: string, token: string, json?: unknown): Promise<GraphResult> {
  let res: Response;
  try {
    res = await fetch(url, {
      ...(method !== "GET" && { method }), // a GET stays exactly the call it always was (the read-only check's tests rely on it)
      headers: { Authorization: `Bearer ${token}`, ...(json !== undefined && { "Content-Type": "application/json" }) },
      ...(json !== undefined && { body: JSON.stringify(json) }),
    });
  } catch {
    return { ok: false, code: null, message: "Couldn't reach WhatsApp. Try again in a moment." };
  }
  const raw = await res.text().catch(() => "");
  if (!res.ok) {
    const e = explainMetaError(res.status, raw);
    return { ok: false, code: e.code, message: token ? e.message.split(token).join("…") : e.message };
  }
  try {
    return { ok: true, data: JSON.parse(raw) };
  } catch {
    return { ok: true, data: null };
  }
}

export const graphGet = (url: string, token: string) => graphRequest("GET", url, token);
export const graphPost = (url: string, token: string, json: unknown) => graphRequest("POST", url, token, json);
export const graphDelete = (url: string, token: string) => graphRequest("DELETE", url, token);

const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

export async function checkWhatsAppHealth(args: { phoneNumberId: string; wabaId?: string | null; token: string }): Promise<WhatsAppHealth> {
  const health: WhatsAppHealth = {
    ok: false,
    checked_at: new Date().toISOString(),
    display_phone_number: null,
    verified_name: null,
    name_status: null,
    quality_rating: null,
    code_verification_status: null,
    status: null,
    connected: false,
    subscribed_apps: null,
    last_error: null,
    last_error_code: null,
  };

  const phone = await graphGet(`${GRAPH_API_BASE}/${encodeURIComponent(args.phoneNumberId)}?fields=${PHONE_FIELDS}`, args.token);
  if (!phone.ok) {
    health.last_error = phone.message;
    health.last_error_code = phone.code;
    return health;
  }
  const p = (phone.data ?? {}) as Record<string, unknown>;
  health.display_phone_number = str(p.display_phone_number);
  health.verified_name = str(p.verified_name);
  health.name_status = str(p.name_status);
  health.quality_rating = str(p.quality_rating);
  health.code_verification_status = str(p.code_verification_status);
  health.status = str(p.status);
  health.connected = health.status === "CONNECTED";
  health.ok = true;

  if (args.wabaId) {
    const apps = await graphGet(`${GRAPH_API_BASE}/${encodeURIComponent(args.wabaId)}/subscribed_apps`, args.token);
    if (apps.ok) {
      const rows = (apps.data as { data?: unknown } | null)?.data;
      // Meta's shape varies ({ whatsapp_business_api_data: { name, id } } or { name, id }): take whatever names or ids exist.
      health.subscribed_apps = Array.isArray(rows)
        ? rows
            .map((r) => {
              const o = (r ?? {}) as Record<string, unknown>;
              const inner = (o.whatsapp_business_api_data ?? o) as Record<string, unknown>;
              return str(inner.name) ?? str(inner.id);
            })
            .filter((n): n is string => !!n)
        : [];
    } else {
      health.last_error = apps.message;
      health.last_error_code = apps.code;
    }
  }

  return health;
}

export function isValidPin(pin: unknown): pin is string {
  return typeof pin === "string" && /^\d{6}$/.test(pin);
}

/** POST /{phoneNumberId}/register. Returns a plain-English error or null. Never logs or returns the PIN. */
export async function registerWhatsAppNumber(args: { phoneNumberId: string; token: string; pin: string }): Promise<{ ok: boolean; error: string | null }> {
  if (!isValidPin(args.pin)) return { ok: false, error: "The PIN must be 6 digits." };
  let res: Response;
  try {
    res = await fetch(`${GRAPH_API_BASE}/${encodeURIComponent(args.phoneNumberId)}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${args.token}` },
      body: JSON.stringify({ messaging_product: "whatsapp", pin: args.pin }),
    });
  } catch {
    return { ok: false, error: "Couldn't reach WhatsApp. Try again in a moment." };
  }
  if (res.ok) return { ok: true, error: null };
  return { ok: false, error: explainMetaError(res.status, await res.text().catch(() => "")).message };
}
