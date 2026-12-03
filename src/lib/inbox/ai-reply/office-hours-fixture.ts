// Test helpers: the office-hours-aware messages depend on the clock, so tests that expect the ordinary (inside hours) wording pin it.
import { afterEach, beforeEach, vi } from "vitest";

/** Wednesday 2026-12-02 06:00 UTC = 11:45 in Nepal: inside the default hours (Sun-Fri 10:00-18:00). */
export const INSIDE_HOURS = Date.parse("2026-12-02T06:00:00Z");
/** The same Wednesday, 17:00 UTC = 22:45 in Nepal: closed; the next opening is 10:00 AM tomorrow. */
export const OUTSIDE_HOURS = Date.parse("2026-12-02T17:00:00Z");

/** Call at the top of a test file: only Date is faked (timers stay real), so async code and debounce timers behave as usual. */
export function pinInsideOfficeHours(at: number = INSIDE_HOURS): void {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at);
  });
  afterEach(() => {
    vi.useRealTimers();
  });
}
