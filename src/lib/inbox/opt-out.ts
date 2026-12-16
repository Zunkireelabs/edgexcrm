// STOP / START on WhatsApp (EDGEX-274): the words, the saved state, and the ONE rule sendMessage() asks before it sends.
//
//   STOP   automatic messages off AND marketing off. A counselor can still write by hand.
//   START  automatic messages on again. Marketing stays off: that needs new consent, which START is not.
//
// Stored per contact, not per chat, in its own table (migration 305): conversations.meta is read and rewritten by several
// places at once, so a STOP kept there could be lost.

import type { SupabaseClient } from "@supabase/supabase-js";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any>;

export type OptOutCommand = "stop" | "start";

/** Channels that follow STOP / START. Website chat keeps its own behaviour. */
const OPT_OUT_PROVIDERS: ReadonlySet<string> = new Set(["whatsapp"]);

export function honorsOptOut(provider: string | null | undefined): boolean {
  return !!provider && OPT_OUT_PROVIDERS.has(provider);
}

// Whole messages only, never words inside a sentence ("I want to stop my IELTS class" is not a STOP).
// The Nepali words are our proposal; Admizz still has to confirm them (EDGEX-274).
const STOP_WORDS = new Set(["stop", "unsubscribe", "stop promotions", "रोक्नुहोस्", "बन्द गर्नुहोस्", "roknuhos", "banda garnuhos"]);
const START_WORDS = new Set(["start", "सुरु गर्नुहोस्", "suru garnuhos"]);

/** Lower case, with punctuation, emoji and invisible characters removed. Nepali vowel signs stay. */
function normalize(text: string): string {
  return text
    .normalize("NFC")
    .toLowerCase()
    .replace(/[​-‍️﻿]/g, "")
    .replace(/[\p{P}\p{S}\s]+/gu, " ")
    .trim();
}

/** Is this whole message (or the button that was tapped) a STOP or a START? Each value is checked on its own. */
export function parseOptOutCommand(...values: (string | null | undefined)[]): OptOutCommand | null {
  const words = values.map((v) => normalize(v ?? ""));
  if (words.some((w) => STOP_WORDS.has(w))) return "stop"; // STOP wins over a START in the same button
  if (words.some((w) => START_WORDS.has(w))) return "start";
  return null;
}

export interface OptOutContact {
  external_contact_id: string;
  contact_phone?: string | null;
  bsuid?: string | null;
}

/** Every key this person is known by: phone digits and/or the WhatsApp business-scoped user id. */
export function contactKeys(c: OptOutContact): string[] {
  const digits = (v: string) => (/^\+?[\d\s()-]+$/.test(v) ? v.replace(/\D/g, "") : v);
  const keys = [c.external_contact_id, c.contact_phone, c.bsuid].filter((v): v is string => !!v?.trim()).map((v) => digits(v.trim()));
  return [...new Set(keys.filter(Boolean))];
}

interface OptOutRow {
  contact_key: string;
  automated_stopped_at: string | null;
  marketing_stopped_at: string | null;
}

async function loadRows(db: Db, tenantId: string, provider: string, keys: string[]): Promise<OptOutRow[]> {
  const { data, error } = await db
    .from("inbox_opt_outs")
    .select("contact_key, automated_stopped_at, marketing_stopped_at")
    .eq("tenant_id", tenantId)
    .eq("provider", provider)
    .in("contact_key", keys);
  if (error) throw new Error(`Could not read opt-outs: ${error.message}`);
  return (data ?? []) as OptOutRow[];
}

/**
 * Save a STOP or START. Returns true when it changed something, so the caller confirms once and not on every repeat.
 * Safe to run twice, and an older command that arrives late never overrides a newer one. Throws when it can't be saved:
 * the caller must retry, a STOP is never dropped.
 */
export async function saveOptOutCommand(
  db: Db,
  args: { tenantId: string; provider: string; contact: OptOutContact; command: OptOutCommand; at: string; text: string | null }
): Promise<boolean> {
  const { tenantId, provider, command, at } = args;
  const keys = contactKeys(args.contact);
  if (keys.length === 0) throw new Error("STOP/START from a contact without an id");

  const existing = await loadRows(db, tenantId, provider, keys);
  const wasStopped = existing.some((r) => r.automated_stopped_at);
  if (command === "start" && !wasStopped) return false; // never stopped: an ordinary message

  const state = {
    automated_stopped_at: command === "stop" ? at : null,
    ...(command === "stop" && { marketing_stopped_at: at }),
    last_command: command,
    last_command_at: at,
    last_command_text: args.text?.slice(0, 200) ?? null,
  };

  let written = 0;
  if (existing.length > 0) {
    const { data, error } = await db
      .from("inbox_opt_outs")
      .update(state)
      .eq("tenant_id", tenantId)
      .eq("provider", provider)
      .in("contact_key", existing.map((r) => r.contact_key))
      .lte("last_command_at", at)
      .select("id");
    if (error) throw new Error(`Could not save ${command}: ${error.message}`);
    written += (data ?? []).length;
    if (written === 0) return false; // a newer command is already saved
  }

  const missing = command === "stop" ? keys.filter((k) => !existing.some((r) => r.contact_key === k)) : [];
  if (missing.length > 0) {
    const { error } = await db
      .from("inbox_opt_outs")
      .insert(missing.map((contact_key) => ({ tenant_id: tenantId, provider, contact_key, ...state })));
    if (error) throw new Error(`Could not save ${command}: ${error.message}`);
    written += missing.length;
  }

  return written > 0 && (command === "stop") !== wasStopped;
}

/** What kind of message is about to go out. A counselor's own words are neither, and are never checked. */
export type RestrictedSend = "automated" | "marketing";

/** May this go out? Throws when the answer can't be read: the caller must then NOT send. */
export async function isSendBlocked(
  db: Db,
  args: { tenantId: string; provider: string; contact: OptOutContact; kind: RestrictedSend }
): Promise<boolean> {
  const rows = await loadRows(db, args.tenantId, args.provider, contactKeys(args.contact));
  return rows.some((r) => (args.kind === "marketing" ? r.marketing_stopped_at : r.automated_stopped_at));
}

// sendMessage()'s error values when it holds a message back.
/** This person typed STOP, and this message is one that STOP covers. */
export const CONTACT_OPTED_OUT = "CONTACT_OPTED_OUT";
/** The STOP list could not be read, so a restricted message was held back rather than sent. */
export const OPT_OUT_CHECK_FAILED = "OPT_OUT_CHECK_FAILED";

export const STOP_CONFIRMATION =
  "Done. You won't get any more automatic messages from us here. If you write to us, a counselor will reply. To turn automatic replies back on, type START.";
export const START_CONFIRMATION = "Automatic replies are back on. You still won't get offers from us.";

/** The grey team-only line in the chat. */
export const STOP_NOTE = "The student typed STOP. Automatic messages and marketing are off. You can still reply by hand.";
export const START_NOTE = "The student typed START. Automatic replies are allowed again. Marketing stays off.";
