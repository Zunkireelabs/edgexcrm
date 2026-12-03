// "Is the team in right now?" for the website chat bubble, answered BEFORE the visitor sends anything: no Chatwoot contact or
// conversation is created, nothing is stored, and nothing tenant-specific comes back, only { online }.
// Same checks as the session endpoint (see session.ts): the inbox must exist and be switched on, and the request must come from the
// tenant's own website (Origin header). Rate limited per address and per inbox.

import type { SupabaseClient } from "@supabase/supabase-js";
import { logger } from "@/lib/logger";
import { checkRateLimit, CHAT_STATUS_INBOX_LIMIT, CHAT_STATUS_IP_LIMIT } from "@/lib/api/rate-limit";
import { channelOnline } from "../ai-reply/office-hours";
import { allowedOriginsFor } from "./settings";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any>;

const INBOX_IDENTIFIER = /^[A-Za-z0-9]{16,64}$/;

export type ChatStatusResult =
  | { ok: true; origin: string; online: boolean }
  | { ok: false; status: 400 | 403 | 404 | 429 | 503; code: string; message: string; retryAfterSeconds?: number };

interface ChannelRow {
  meta: { website_chat_ai?: unknown; website_chat?: { enabled?: boolean; inboxType?: string; inboxIdentifier?: string; settings?: { websiteHost?: string } } } | null;
}

const NOT_FOUND: ChatStatusResult = { ok: false, status: 404, code: "NOT_FOUND", message: "Chat is not available" };

export async function getChatStatus(input: { db: Db; inboxIdentifier: unknown; origin: string | null; ip: string; now?: number }): Promise<ChatStatusResult> {
  const { db, ip } = input;
  if (process.env.INBOX_CHATWOOT_ENABLED !== "true") return NOT_FOUND;
  if (typeof input.inboxIdentifier !== "string" || !INBOX_IDENTIFIER.test(input.inboxIdentifier)) {
    return { ok: false, status: 400, code: "VALIDATION_ERROR", message: "Invalid chat id" };
  }
  const inboxIdentifier = input.inboxIdentifier;

  const ipLimit = await checkRateLimit(`chat_status_ip:${ip}`, CHAT_STATUS_IP_LIMIT);
  if (!ipLimit.allowed) return tooMany(ipLimit.retryAfterSeconds);

  const { data, error } = await db
    .from("inbox_channels")
    .select("meta")
    .eq("provider", "chatwoot")
    .eq("status", "active")
    .eq("meta->website_chat->>inboxIdentifier", inboxIdentifier)
    .maybeSingle();
  if (error) {
    logger.error({ err: error.message }, "chat status: could not look up the inbox");
    return { ok: false, status: 503, code: "UNAVAILABLE", message: "Chat is temporarily unavailable" };
  }
  const chat = (data as ChannelRow | null)?.meta?.website_chat;
  if (!chat || chat.inboxType !== "api" || chat.enabled !== true || !chat.settings?.websiteHost) return NOT_FOUND;

  const origin = (input.origin ?? "").trim().toLowerCase();
  if (!origin) return { ok: false, status: 403, code: "FORBIDDEN", message: "This request must come from a website" };
  if (!allowedOriginsFor(chat.settings.websiteHost).includes(origin)) {
    return { ok: false, status: 403, code: "FORBIDDEN", message: "This website is not allowed to use this chat" };
  }

  const inboxLimit = await checkRateLimit(`chat_status_inbox:${inboxIdentifier}`, CHAT_STATUS_INBOX_LIMIT);
  if (!inboxLimit.allowed) return tooMany(inboxLimit.retryAfterSeconds);

  return { ok: true, origin, online: channelOnline((data as ChannelRow).meta, input.now) };
}

function tooMany(retryAfterSeconds: number): ChatStatusResult {
  return { ok: false, status: 429, code: "RATE_LIMITED", message: "Too many requests, please try again shortly", retryAfterSeconds };
}
