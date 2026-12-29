import { zonedTimeToUtc } from "@/lib/sms/quiet-hours";
import { toCompanyLocal, wallClockLabel } from "../../email-campaigns/lib/company-time";
import { realSendTime } from "../lib/schedule";
import type { SmsSettings } from "../lib/types";

/** Under the picker: says when a time inside quiet hours will really go out. Nothing otherwise. */
export function QuietHoursNote({ sendAtLocal, settings }: { sendAtLocal: string; settings: SmsSettings | null }) {
  const timeZone = settings?.resolved_timezone;
  const parts = sendAtLocal.match(/\d+/g)?.map(Number);
  if (!settings || !timeZone || parts?.length !== 5) return null;
  const [y, mo, d, h, mi] = parts;
  const at = zonedTimeToUtc(y, mo, d, h, mi, timeZone);
  const real = realSendTime(at, settings, timeZone);
  if (real.getTime() === at.getTime()) return null;
  return (
    <p className="rounded-md border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800">
      This is in your quiet hours. It will go out at {wallClockLabel(toCompanyLocal(real, timeZone))}, when they end.
    </p>
  );
}
