// When a scheduled SMS campaign really goes out, using the same quiet-hours rule as the send job.
import { resolveSendWindow } from "@/lib/sms/quiet-hours";
import type { SmsSettings } from "./types";

/** `at` itself, or the end of the company's quiet hours when `at` falls inside them. */
export function realSendTime(at: Date, settings: SmsSettings, timeZone: string): Date {
  if (!settings.quiet_hours_enabled) return at;
  const window = resolveSendWindow(at, timeZone, settings.quiet_hours_start, settings.quiet_hours_end);
  return window.allowed ? at : window.deferUntil;
}
