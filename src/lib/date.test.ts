import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatDate, formatDateTime, formatTime, toLocalDateString } from "./date";

// "Now" is pinned so "this year" is stable: 2026-12-06 12:00 UTC.
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-06T12:00:00Z"));
});
afterEach(() => vi.useRealTimers());

describe("formatDate", () => {
  it("this year: no year", () => {
    expect(formatDate("2026-11-20T10:00:00Z", "UTC")).toBe("Nov 20");
  });
  it("another year: with the year", () => {
    expect(formatDate("2025-11-20T10:00:00Z", "UTC")).toBe("Nov 20, 2025");
  });
  it("accepts a Date", () => {
    expect(formatDate(new Date("2025-03-02T10:00:00Z"), "UTC")).toBe("Mar 2, 2025");
  });
  it("null / undefined / empty / invalid → dash", () => {
    expect(formatDate(null)).toBe("—");
    expect(formatDate(undefined)).toBe("—");
    expect(formatDate("")).toBe("—");
    expect(formatDate("not a date")).toBe("—");
  });
  it("a date-only value is that calendar day (never shifted)", () => {
    expect(formatDate("2026-11-30")).toBe("Nov 30");
    expect(formatDate("2025-01-01")).toBe("Jan 1, 2025");
    // even when a time zone is passed, a calendar day has nothing to convert
    expect(formatDate("2026-11-30", "Pacific/Honolulu")).toBe("Nov 30");
  });
});

describe("formatDateTime", () => {
  it("this year: no year, time without seconds", () => {
    expect(formatDateTime("2026-09-28T13:53:20Z", "UTC")).toBe("Sep 28, 1:53 PM");
  });
  it("another year: with the year", () => {
    expect(formatDateTime("2025-09-28T13:53:20Z", "UTC")).toBe("Sep 28, 2025, 1:53 PM");
  });
  it("morning times with AM", () => {
    expect(formatDateTime("2026-09-29T11:39:50Z", "UTC")).toBe("Sep 29, 11:39 AM");
  });
  it("the same text for a string and a Date", () => {
    const iso = "2026-09-28T13:53:20Z";
    expect(formatDateTime(new Date(iso), "UTC")).toBe(formatDateTime(iso, "UTC"));
  });
  it("respects the time zone it is given", () => {
    expect(formatDateTime("2026-09-28T13:53:20Z", "Asia/Kathmandu")).toBe("Sep 28, 7:38 PM");
  });
  it("dash for missing or invalid", () => {
    expect(formatDateTime(null)).toBe("—");
    expect(formatDateTime("not a date")).toBe("—");
  });
  it("a date-only value shows just the day", () => {
    expect(formatDateTime("2026-11-30")).toBe("Nov 30");
  });
});

describe("formatTime", () => {
  it("4:32 PM", () => {
    expect(formatTime("2026-11-20T16:32:00Z", "UTC")).toBe("4:32 PM");
  });
  it("dash for null, invalid and date-only (no time of day)", () => {
    expect(formatTime(null)).toBe("—");
    expect(formatTime("nope")).toBe("—");
    expect(formatTime("2026-11-30")).toBe("—");
  });
});

describe("toLocalDateString", () => {
  it("still formats YYYY-MM-DD from the local clock", () => {
    expect(toLocalDateString(new Date(2026, 8, 5))).toBe("2026-09-05");
  });
});

describe("formatMonthYear", () => {
  it("shows month and year, treats a date-only string as that calendar day, and dashes a bad value", async () => {
    const { formatMonthYear } = await import("./date");
    expect(formatMonthYear("2027-02-01")).toBe("Feb 2027");
    expect(formatMonthYear("2026-12-31")).toBe("Dec 2026");
    expect(formatMonthYear(null)).toBe("—");
    expect(formatMonthYear("garbage")).toBe("—");
  });
});
