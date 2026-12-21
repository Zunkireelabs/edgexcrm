// EDGEX-291: the switches for AI replies on WhatsApp. Pure (no network, no database), safe for routes and screens.
//
// Three switches, all off by default: the server's env, the channel's meta.whatsapp_ai, and the chat's ai_autonomy. In this
// build the channel switch can only be "off" or "test": there is deliberately no value that means "everyone".

import { contactKeys } from "./opt-out";

export interface WhatsappAiConfig {
  mode: "off" | "test";
  siteId: string;
  /** The client's own website, e.g. admizzeducation.com. An answer whose link is on any other host is never sent. */
  siteHost: string;
  /** Digits with country code. Matched exactly against the number a reply would go to. */
  testNumbers: string[];
}

export const OFF: WhatsappAiConfig = { mode: "off", siteId: "", siteHost: "", testNumbers: [] };
export const MAX_TEST_NUMBERS = 20;

const SITE_ID = /^[A-Za-z0-9._-]{1,100}$/;
const NUMBER = /^[1-9]\d{7,14}$/;
const HOST = /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** WhatsApp's own switch. The website chat's INBOX_AI_REPLY_ENABLED is deliberately not read here: it is already on in production. */
export function whatsappAiEnv(env: Record<string, string | undefined> = process.env): { url: string; key: string } | null {
  if (env.INBOX_WHATSAPP_AI_ENABLED !== "true") return null;
  const url = env.ZUNKIREE_SEARCH_URL?.trim().replace(/\/+$/, "");
  const key = env.ZUNKIREE_SEARCH_KEY?.trim();
  return url && key ? { url, key } : null;
}

/** What a channel's meta says. Anything missing or odd, in any part, means off. */
export function readWhatsappAiConfig(meta: unknown): WhatsappAiConfig {
  const raw = (meta as { whatsapp_ai?: { mode?: unknown; siteId?: unknown; siteHost?: unknown; testNumbers?: unknown } } | null | undefined)?.whatsapp_ai;
  if (!raw || raw.mode !== "test" || typeof raw.siteId !== "string" || !SITE_ID.test(raw.siteId)) return OFF;
  if (typeof raw.siteHost !== "string" || !HOST.test(raw.siteHost)) return OFF;
  const numbers = raw.testNumbers;
  if (!Array.isArray(numbers) || numbers.length === 0 || numbers.length > MAX_TEST_NUMBERS) return OFF;
  if (!numbers.every((n): n is string => typeof n === "string" && NUMBER.test(n))) return OFF;
  return { mode: "test", siteId: raw.siteId, siteHost: raw.siteHost, testNumbers: numbers };
}

/**
 * Do the channel's switches cover a chat with this contact? `externalContactId` is who a reply is addressed to, so that is
 * what is matched: exactly, with the country code, never by the last digits.
 */
export function channelCoversContact(channel: { meta: unknown; status?: unknown }, externalContactId: string | null | undefined): boolean {
  if (channel.status !== "active") return false;
  if ((channel.meta as { accept_required?: unknown } | null)?.accept_required !== true) return false;
  const config = readWhatsappAiConfig(channel.meta);
  if (config.mode !== "test" || !externalContactId) return false;
  return contactKeys({ external_contact_id: externalContactId }).some((key) => config.testNumbers.includes(key));
}

export type ParsedSettings = { ok: true; value: WhatsappAiConfig } | { ok: false; errors: Record<string, string[]> };

/** Validates what the settings form sends. Numbers may be typed with +, spaces or dashes; they are stored as digits. */
export function parseWhatsappAiSettings(input: unknown): ParsedSettings {
  if (!input || typeof input !== "object" || Array.isArray(input)) return { ok: false, errors: { whatsapp_ai: ["Must be an object"] } };
  const { mode, siteId, siteHost, testNumbers } = input as { mode?: unknown; siteId?: unknown; siteHost?: unknown; testNumbers?: unknown };
  if (mode !== "off" && mode !== "test") return { ok: false, errors: { mode: ["Choose Off or Test numbers only"] } };

  const errors: Record<string, string[]> = {};
  const id = typeof siteId === "string" ? siteId.trim() : "";
  if (siteId !== undefined && (typeof siteId !== "string" || (id && !SITE_ID.test(id)))) errors.siteId = ["Use letters, numbers, dots, dashes or underscores only"];
  else if (mode === "test" && !id) errors.siteId = ["Enter the site ID to turn AI replies on"];

  const host = typeof siteHost === "string" ? siteHost.trim().toLowerCase() : "";
  if (siteHost !== undefined && (typeof siteHost !== "string" || (host && !HOST.test(host)))) errors.siteHost = ["Enter the website's address only, for example admizzeducation.com"];
  else if (mode === "test" && !host) errors.siteHost = ["Enter your website to turn AI replies on"];

  const numbers: string[] = [];
  if (testNumbers !== undefined && !Array.isArray(testNumbers)) errors.testNumbers = ["Must be a list of numbers"];
  else {
    for (const raw of (testNumbers ?? []) as unknown[]) {
      const text = typeof raw === "string" ? raw.trim() : "";
      const digits = /^\+?[\d\s()-]+$/.test(text) ? text.replace(/\D/g, "") : "";
      if (!NUMBER.test(digits)) {
        errors.testNumbers = ["Each number needs its country code and digits only, for example +977 98XXXXXXXX"];
        break;
      }
      if (!numbers.includes(digits)) numbers.push(digits);
    }
    if (!errors.testNumbers && numbers.length > MAX_TEST_NUMBERS) errors.testNumbers = [`At most ${MAX_TEST_NUMBERS} numbers`];
    if (!errors.testNumbers && mode === "test" && numbers.length === 0) errors.testNumbers = ["Add at least one number to test with"];
  }
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { mode, siteId: id, siteHost: host, testNumbers: numbers } };
}
