import { describe, it, expect } from "vitest";
import { DEFAULT_OFFICE_HOURS, closedSentence, formatClock, isOpen, nextOpening, parseOfficeHours, readOfficeHours, timezoneLabel, type OfficeHours } from "./office-hours";
import { autoMessageText } from "./messages";
import { AI_FAILED_MESSAGE, ATTACHMENT_ACK_MESSAGE, HANDOFF_MESSAGE, HANDOFF_WAIT_MESSAGE, HOLDING_MESSAGE } from "./config";
import { INSIDE_HOURS, OUTSIDE_HOURS } from "./office-hours-fixture";

// 2026-12-02 is a Wednesday. Nepal is UTC+05:45 all year (no daylight saving).
const at = (iso: string) => Date.parse(iso);
const H = DEFAULT_OFFICE_HOURS; // Sun-Fri 10:00-18:00 Asia/Kathmandu

describe("isOpen (Sun-Fri 10:00-18:00 Nepal time)", () => {
  it("is open during the day on an open weekday", () => {
    expect(isOpen(at("2026-12-02T06:00:00Z"), H)).toBe(true); // Wed 11:45
  });
  it("opens at 10:00 sharp and closes at 18:00 sharp (the close minute is out)", () => {
    expect(isOpen(at("2026-12-02T04:14:00Z"), H)).toBe(false); // 09:59
    expect(isOpen(at("2026-12-02T04:15:00Z"), H)).toBe(true); // 10:00
    expect(isOpen(at("2026-12-02T12:14:00Z"), H)).toBe(true); // 17:59
    expect(isOpen(at("2026-12-02T12:15:00Z"), H)).toBe(false); // 18:00
  });
  it("uses the office time zone, not the server's: 20:00 UTC Wednesday is already 01:45 Thursday in Nepal (closed, and a different day)", () => {
    expect(isOpen(at("2026-12-02T20:00:00Z"), H)).toBe(false);
    // 18:30 UTC Tuesday is Wednesday 00:15 in Nepal: just after midnight, closed. 04:30 UTC Wednesday is 10:15 Wednesday: open.
    expect(isOpen(at("2026-12-01T18:30:00Z"), H)).toBe(false);
    expect(isOpen(at("2026-12-02T04:30:00Z"), H)).toBe(true);
  });
  it("is closed on a closed day (Saturday) all day", () => {
    expect(isOpen(at("2026-12-05T06:00:00Z"), H)).toBe(false); // Sat 11:45
  });
  it("works for another zone and for 24:00 closing", () => {
    const ny: OfficeHours = { timezone: "America/New_York", days: [1, 2, 3, 4, 5], open: "09:00", close: "24:00" };
    expect(isOpen(at("2026-12-02T15:00:00Z"), ny)).toBe(true); // Wed 10:00 EST
    expect(isOpen(at("2026-12-03T04:59:00Z"), ny)).toBe(true); // Wed 23:59 EST
    expect(isOpen(at("2026-12-03T05:00:00Z"), ny)).toBe(false); // Thu 00:00 EST is before 09:00
  });
});

describe("nextOpening", () => {
  it("before opening today: today", () => {
    expect(nextOpening(at("2026-12-02T02:00:00Z"), H)).toBe("10:00 AM today (Nepal time)"); // Wed 07:45
  });
  it("after closing on an open weekday: tomorrow", () => {
    expect(nextOpening(OUTSIDE_HOURS, H)).toBe("10:00 AM tomorrow (Nepal time)"); // Wed 22:45
  });
  it("just after midnight Thursday Nepal time (Wednesday in UTC): today, by the OFFICE's clock", () => {
    expect(nextOpening(at("2026-12-02T19:00:00Z"), H)).toBe("10:00 AM today (Nepal time)"); // Thu 00:45
  });
  it("Friday evening: Saturday is closed, so Sunday", () => {
    expect(nextOpening(at("2026-12-04T17:00:00Z"), H)).toBe("10:00 AM on Sunday (Nepal time)"); // Fri 22:45 -> Sat closed -> Sun
  });
  it("on a closed day: the next open day", () => {
    expect(nextOpening(at("2026-12-05T06:00:00Z"), H)).toBe("10:00 AM tomorrow (Nepal time)"); // Sat -> Sun
  });
  it("while open it points at the next day's opening", () => {
    expect(nextOpening(INSIDE_HOURS, H)).toBe("10:00 AM tomorrow (Nepal time)");
  });
  it("is null when no day is open", () => {
    expect(nextOpening(INSIDE_HOURS, { ...H, days: [] })).toBeNull();
  });
  it("names another zone plainly", () => {
    expect(timezoneLabel("Asia/Kathmandu")).toBe("Nepal time");
    expect(timezoneLabel("Asia/Kolkata")).toBe("Asia/Kolkata time");
    expect(nextOpening(at("2026-12-02T02:00:00Z"), { ...H, timezone: "Asia/Kolkata", days: [3] })).toBe("10:00 AM today (Asia/Kolkata time)"); // Wed 07:30 IST
  });
  it("formats 12 hour clock times", () => {
    expect(formatClock("00:00")).toBe("12:00 AM");
    expect(formatClock("12:05")).toBe("12:05 PM");
    expect(formatClock("18:30")).toBe("6:30 PM");
    expect(formatClock("24:00")).toBe("12:00 AM");
  });
});

describe("closedSentence", () => {
  it("says when a counsellor will reply", () => {
    expect(closedSentence(OUTSIDE_HOURS, H)).toBe("We're closed now. A counsellor will reply from 10:00 AM tomorrow (Nepal time).");
  });
  it("still says something sensible when no day is open", () => {
    expect(closedSentence(OUTSIDE_HOURS, { ...H, days: [] })).toBe("We're closed now. A counsellor will reply as soon as we're back.");
  });
});

describe("readOfficeHours / parseOfficeHours", () => {
  it("defaults to Sun-Fri 10:00-18:00 Asia/Kathmandu when nothing is saved", () => {
    expect(readOfficeHours(undefined)).toEqual({ timezone: "Asia/Kathmandu", days: [0, 1, 2, 3, 4, 5], open: "10:00", close: "18:00" });
    expect(readOfficeHours({ website_chat_ai: { enabled: true } })).toEqual(DEFAULT_OFFICE_HOURS);
  });
  it("reads saved hours, and falls back to the defaults for a half-saved value (never closed all day by accident)", () => {
    const saved = { timezone: "Asia/Kolkata", days: [1, 2], open: "09:00", close: "17:30" };
    expect(readOfficeHours({ website_chat_ai: { officeHours: saved } })).toEqual(saved);
    expect(readOfficeHours({ website_chat_ai: { officeHours: { timezone: "Asia/Kolkata" } } })).toEqual(DEFAULT_OFFICE_HOURS);
    expect(readOfficeHours({ website_chat_ai: { officeHours: { ...saved, close: "08:00" } } })).toEqual(DEFAULT_OFFICE_HOURS);
  });
  it("validates: time zone, days, HH:MM, close after open", () => {
    const base = { timezone: "Asia/Kathmandu", days: [1], open: "10:00", close: "18:00" };
    expect(parseOfficeHours(base)).toEqual({ ok: true, value: base });
    expect(parseOfficeHours({ ...base, days: [3, 1, 3] })).toEqual({ ok: true, value: { ...base, days: [1, 3] } }); // sorted, no duplicates
    for (const bad of [
      { ...base, timezone: "Mars/Olympus" },
      { ...base, timezone: "" },
      { ...base, days: [] },
      { ...base, days: [7] },
      { ...base, days: ["1"] },
      { ...base, open: "9:00" },
      { ...base, open: "25:00" },
      { ...base, close: "18:60" },
      { ...base, close: "10:00" },
      { ...base, close: "09:00" },
      null,
      [],
      "x",
    ]) {
      expect(parseOfficeHours(bad).ok).toBe(false);
    }
  });
});

describe("every automatic message, inside and outside office hours", () => {
  const meta = { website_chat_ai: { enabled: true, siteId: "admizz-edu" } }; // default hours
  const inside: Record<string, string> = { handoff: HANDOFF_MESSAGE, holding: HOLDING_MESSAGE, failure: AI_FAILED_MESSAGE, handoff_wait: HANDOFF_WAIT_MESSAGE, attachment: ATTACHMENT_ACK_MESSAGE };

  for (const kind of Object.keys(inside) as Array<keyof typeof inside & Parameters<typeof autoMessageText>[0]>) {
    it(`${kind}: today's wording inside hours`, () => {
      expect(autoMessageText(kind, meta, INSIDE_HOURS)).toBe(inside[kind]);
    });
    it(`${kind}: says "We're closed now" and when a counsellor will reply, outside hours`, () => {
      const text = autoMessageText(kind, meta, OUTSIDE_HOURS);
      expect(text).toContain("We're closed now. A counsellor will reply from 10:00 AM tomorrow (Nepal time).");
      expect(text).not.toBe(inside[kind]);
    });
  }
  it("follows the channel's own saved hours", () => {
    const weekdaysOnly = { website_chat_ai: { officeHours: { timezone: "Asia/Kathmandu", days: [1, 2, 3, 4, 5], open: "09:00", close: "17:00" } } };
    expect(autoMessageText("handoff_wait", weekdaysOnly, at("2026-12-05T06:00:00Z"))).toBe("Your chat is with our counsellors. We're closed now. A counsellor will reply from 9:00 AM on Monday (Nepal time).");
  });
  it("the handoff wording keeps its first sentence outside hours", () => {
    expect(autoMessageText("handoff", meta, OUTSIDE_HOURS)).toBe("Thanks, I've passed your question to our counsellors. We're closed now. A counsellor will reply from 10:00 AM tomorrow (Nepal time).");
  });
});
